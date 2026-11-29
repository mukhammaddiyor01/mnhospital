import { INestApplication, InternalServerErrorException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { createAuthFixture } from '../../../test/auth-fixture';
import { MemberType } from '../member/enums/member.enum';
import { MemberService } from '../member/member.service';
import { AuthService, SESSION_IDLE_MS } from './auth.service';
import { NativePatientSessionController, NativePatientSessionGuard } from './native-patient-session.controller';
import { NativeSessionRateLimitService } from './native-session-rate-limit.service';
import { configureRequestParsers } from '../../libs/security/native-session-http';

describe('Native patient session HTTP boundary', () => {
	let app: INestApplication;
	let fixture: ReturnType<typeof createAuthFixture>;
	let login: jest.Mock;
	let consumeLoginAttempt: jest.Mock;
	const previousGate = process.env.NATIVE_PATIENT_SESSION_ENABLED;
	const previousNodeEnv = process.env.NODE_ENV;

	beforeEach(async () => {
		process.env.NATIVE_PATIENT_SESSION_ENABLED = 'true';
		fixture = createAuthFixture();
		const profile = fixture.profile(MemberType.PATIENT);
		login = jest.fn(async () => profile);
		consumeLoginAttempt = jest.fn();
		const module = await Test.createTestingModule({
			controllers: [NativePatientSessionController],
			providers: [
			NativePatientSessionGuard,
			{ provide: MemberService, useValue: { login } },
			{ provide: AuthService, useValue: fixture.auth },
			{ provide: NativeSessionRateLimitService, useValue: { consumeLoginAttempt } },
			],
		}).compile();
		app = module.createNestApplication({ bodyParser: false });
		configureRequestParsers(app);
		await app.init();
	});
	afterEach(async () => {
		if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = previousNodeEnv;
		await app.close();
	});
	afterAll(() => {
		if (previousGate === undefined) delete process.env.NATIVE_PATIENT_SESSION_ENABLED;
		else process.env.NATIVE_PATIENT_SESSION_ENABLED = previousGate;
	});

	it('logs in, rotates, and logs out only the signed patient session without cookies', async () => {
		const first = await request(app.getHttpServer()).post('/mobile/session/login')
			.send({ memberNick: 'patient', memberPassword: 'FixturePass123' }).expect(201);
		expect(first.headers['cache-control']).toBe('no-store');
		expect(first.headers['set-cookie']).toBeUndefined();
		expect(first.body).toMatchObject({ patientId: expect.any(String), accessToken: expect.any(String), refreshToken: expect.any(String) });
		expect(Date.parse(first.body.accessExpiresAt)).toBeGreaterThan(Date.now());
		expect(consumeLoginAttempt).toHaveBeenCalledWith(expect.any(String), 'patient');
		const second = await request(app.getHttpServer()).post('/mobile/session/refresh')
			.send({ refreshToken: first.body.refreshToken, previousAccessToken: first.body.accessToken }).expect(201);
		expect(second.body.refreshToken).not.toBe(first.body.refreshToken);
		await request(app.getHttpServer()).post('/mobile/session/logout')
			.send({ refreshToken: first.body.refreshToken, previousAccessToken: second.body.accessToken }).expect(201, { success: true });
		await expect(fixture.auth.verifyToken(second.body.accessToken)).rejects.toMatchObject({ status: 401 });
	});

	it('rejects role injection, browser-origin requests, and disabled routes', async () => {
		await request(app.getHttpServer()).post('/mobile/session/login')
			.send({ memberNick: 'patient', memberPassword: 'FixturePass123', memberType: 'ADMIN' }).expect(400);
		expect(login).not.toHaveBeenCalled();
		await request(app.getHttpServer()).post('/mobile/session/login').set('Origin', 'https://example.com')
			.send({ memberNick: 'patient', memberPassword: 'FixturePass123' }).expect(403);
		await request(app.getHttpServer()).post('/mobile/session/login').set('Cookie', 'mn-hospital-refresh=secret')
			.send({ memberNick: 'patient', memberPassword: 'FixturePass123' }).expect(403);
		await request(app.getHttpServer()).post('/mobile/session/login?patientId=other')
			.send({ memberNick: 'patient', memberPassword: 'FixturePass123' }).expect(400);
		await request(app.getHttpServer()).post('/mobile/session/login')
			.set('Content-Type', 'text/plain').send('patient').expect(415);
		process.env.NATIVE_PATIENT_SESSION_ENABLED = 'false';
		await request(app.getHttpServer()).post('/mobile/session/login')
			.send({ memberNick: 'patient', memberPassword: 'FixturePass123' }).expect(404);
	});

	it('enforces the native body limit and production HTTPS boundary', async () => {
		const oversized = await request(app.getHttpServer()).post('/mobile/session/login')
			.send({ memberNick: 'patient', memberPassword: 'x'.repeat(9000) }).expect(413);
		expect(oversized.body).toEqual({ statusCode: 413, message: 'Request is too large' });
		const malformed = await request(app.getHttpServer()).post('/mobile/session/login')
			.set('Content-Type', 'application/json').send('{').expect(400);
		expect(malformed.body).toEqual({ statusCode: 400, message: 'Invalid JSON request' });
		process.env.NODE_ENV = 'production';
		await request(app.getHttpServer()).post('/mobile/session/login')
			.send({ memberNick: 'patient', memberPassword: 'FixturePass123' }).expect(403);
		expect(login).not.toHaveBeenCalled();
	});

	it.each([
		['Content-Type', 'application/json; charset=latin1'],
		['Content-Encoding', 'compress'],
	])('does not quote an unsupported %s back to the caller', async (header, value) => {
		const result = await request(app.getHttpServer()).post('/mobile/session/login')
			.set('Content-Type', 'application/json').set(header, value).send('{}').expect(415);
		expect(result.body).toEqual({ statusCode: 415, message: 'Invalid request' });
		expect(login).not.toHaveBeenCalled();
	});

	it('gives the same generic response for invalid patient credentials', async () => {
		login.mockRejectedValueOnce(new InternalServerErrorException('private reason'));
		const result = await request(app.getHttpServer()).post('/mobile/session/login')
			.send({ memberNick: 'patient', memberPassword: 'wrongpass' }).expect(401);
		expect(JSON.stringify(result.body)).not.toContain('private reason');
	});

	it('rejects another session and staff refresh before rotating', async () => {
		const patient = await fixture.auth.startSession(fixture.profile(MemberType.PATIENT));
		const other = await fixture.auth.startSession(fixture.profile(MemberType.PATIENT));
		const doctor = await fixture.auth.startSession(fixture.profile(MemberType.DOCTOR));
		for (const [refreshToken, previousAccessToken] of [
			[patient.refreshToken, other.accessToken],
			[doctor.refreshToken, doctor.accessToken],
		]) {
			const result = await request(app.getHttpServer()).post('/mobile/session/refresh')
				.send({ refreshToken, previousAccessToken }).expect(401);
			expect(result.body.message).toBe('Invalid patient session');
		}
		await expect(fixture.auth.verifyToken(patient.accessToken)).resolves.toMatchObject({ memberType: MemberType.PATIENT });
	});

	it('revokes the patient session when an already rotated native credential is replayed', async () => {
		const first = await fixture.auth.startSession(fixture.profile(MemberType.PATIENT));
		const second = await request(app.getHttpServer()).post('/mobile/session/refresh')
			.send({ refreshToken: first.refreshToken, previousAccessToken: first.accessToken }).expect(201);
		await request(app.getHttpServer()).post('/mobile/session/refresh')
			.send({ refreshToken: first.refreshToken, previousAccessToken: first.accessToken }).expect(401);
		await expect(fixture.auth.verifyToken(second.body.accessToken)).rejects.toMatchObject({ status: 401 });
	});

	const send = (route: string, session: { refreshToken: string; accessToken: string }) =>
		request(app.getHttpServer()).post(`/mobile/session/${route}`)
			.send({ refreshToken: session.refreshToken, previousAccessToken: session.accessToken });

	it.each(['refresh', 'logout'])('requires a genuine previous access JWT for %s', async (route) => {
		const session = await fixture.auth.startSession(fixture.profile(MemberType.PATIENT));
		const claims = await fixture.jwt.verifyAsync(session.accessToken);
		await request(app.getHttpServer()).post(`/mobile/session/${route}`)
			.send({ refreshToken: session.refreshToken }).expect(400);
		for (const accessToken of [
			new JwtService({ secret: 'someone-else' }).sign(claims),
			fixture.jwt.sign({ ...claims, memberType: MemberType.DOCTOR }),
			fixture.jwt.sign({ ...claims, tokenType: 'refresh' }),
		])
			await send(route, { ...session, accessToken }).expect(401);
		await expect(fixture.auth.verifyToken(session.accessToken)).resolves.toBeDefined();
	});

	it('accepts an expired previous access JWT but not an expired session', async () => {
		const session = await fixture.auth.startSession(fixture.profile(MemberType.PATIENT));
		const claims = await fixture.jwt.verifyAsync(session.accessToken);
		const accessToken = fixture.jwt.sign({ ...claims, exp: claims.iat - 1 });
		const next = (await send('refresh', { ...session, accessToken }).expect(201)).body;
		const record = [...fixture.records.values()][0];
		record.updatedAt = new Date(Date.now() - SESSION_IDLE_MS - 1000);
		await send('refresh', next).expect(401);
		record.updatedAt = new Date();
		record.expiresAt = new Date(Date.now() - 1000);
		await send('refresh', next).expect(401);
	});

	it.each([
		['disabled account', { memberStatus: 'BLOCK' }],
		['changed password', { sessionVersion: 1 }],
	])('revokes the session on refresh after a %s', async (_reason, change) => {
		const owner = fixture.profile(MemberType.PATIENT);
		const session = await fixture.auth.startSession(owner);
		Object.assign(owner, change);
		await send('refresh', session).expect(401);
		expect([...fixture.records.values()][0].revokedAt).toBeInstanceOf(Date);
	});

	it('answers a repeated logout with the same success', async () => {
		const session = await fixture.auth.startSession(fixture.profile(MemberType.PATIENT));
		await send('logout', session).expect(201, { success: true });
		await send('logout', session).expect(201, { success: true });
		await send('refresh', session).expect(401);
	});
});
