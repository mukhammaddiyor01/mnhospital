import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { NestExpressApplication } from '@nestjs/platform-express';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import { Connection, Model, Types } from 'mongoose';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { AuthService, SESSION_IDLE_MS } from '../src/components/auth/auth.service';
import { NativeSessionRateLimitService } from '../src/components/auth/native-session-rate-limit.service';
import { createInputValidationPipe } from '../src/libs/input-validation';
import { configureRequestParsers, configureTrustedProxy } from '../src/libs/security/native-session-http';

// Opt in with a disposable Mongo URI. Never uses or drops the configured application database.
const persistence = process.env.MN_NATIVE_SESSION_TEST_URI ? describe : describe.skip;
persistence('Native patient session with the complete API and real Mongo persistence', () => {
	jest.setTimeout(60000);
	const databaseName = `mn_native_${new Types.ObjectId()}`;
	const password = 'TestPassword123';
	const originalEnv = { ...process.env };
	let app: NestExpressApplication;
	let connection: Connection;
	let members: Model<any>;
	let sessions: Model<any>;
	let attempts: Model<any>;

	async function boot() {
		const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
		app = module.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: false });
		// Same wiring as main.ts.
		configureTrustedProxy(app);
		configureRequestParsers(app);
		app.useWebSocketAdapter(new WsAdapter(app));
		app.useGlobalPipes(createInputValidationPipe());
		// A listening server: concurrent supertest requests reset connections otherwise.
		await app.listen(0, '127.0.0.1');
		connection = app.get(getConnectionToken());
		expect(connection.name).toBe(databaseName);
		await Promise.all(connection.modelNames().map((name) => connection.model(name).init()));
		members = app.get(getModelToken('Member'));
		sessions = app.get(getModelToken('RefreshToken'));
		attempts = app.get(getModelToken('NativeSessionAttempt'));
	}

	beforeAll(async () => {
		const uri = new URL(process.env.MN_NATIVE_SESSION_TEST_URI);
		uri.pathname = `/${databaseName}`;
		Object.assign(process.env, {
			MONGO_DEV: uri.toString(),
			NODE_ENV: 'test',
			SECRET_TOKEN: 'native-persistence-fixture-secret',
			CLINIC_TIME_ZONE: 'Asia/Tashkent',
			CLINIC_CURRENCY: 'UZS',
			EXIMBAY_TEST_MODE: 'simulated',
			AI_CHAT_ENABLED: 'false',
			NATIVE_PATIENT_SESSION_ENABLED: 'true',
			NATIVE_SESSION_RATE_LIMIT_SECRET: 'native-persistence-rate-limit-secret-0123456789',
			NATIVE_SESSION_TRUST_PROXY_HOPS: '1',
		});
		await boot();
	});
	beforeEach(async () => {
		await Promise.all([members.deleteMany({}), sessions.deleteMany({}), attempts.deleteMany({})]);
	});
	afterEach(() => {
		process.env.NODE_ENV = 'test';
	});
	afterAll(async () => {
		try {
			if (connection?.name === databaseName && /^mn_native_[a-f\d]{24}$/.test(databaseName))
				await connection.dropDatabase();
		} finally {
			await app?.close();
			process.env = originalEnv;
		}
	});

	const post = (route: string, body: object) =>
		request(app.getHttpServer()).post(`/mobile/session/${route}`).send(body);
	const gql = (query: string, token?: string, cookie?: string) => {
		const req = request(app.getHttpServer()).post('/graphql').set('Apollo-Require-Preflight', 'true');
		if (token) req.set('Authorization', `Bearer ${token}`);
		if (cookie) req.set('Cookie', cookie);
		return req.send({ query });
	};
	async function patient(memberNick = 'native-patient', extra: object = {}) {
		const memberPassword = await app.get(AuthService).hashPassword(password);
		return members.create({ memberNick, memberPassword, ...extra });
	}
	async function signIn(memberNick = 'native-patient') {
		return (await post('login', { memberNick, memberPassword: password }).expect(201)).body;
	}
	const credential = (session: any) => ({
		refreshToken: session.refreshToken,
		previousAccessToken: session.accessToken,
	});
	const row = (session: any) =>
		sessions.findById(session.refreshToken.slice(0, 24)).select('+tokenHash +usedTokenHashes').lean<any>();

	it('persists only token hashes and keeps the session across an API restart', async () => {
		const account = await patient();
		const first = await signIn();
		expect(first.patientId).toBe(String(account._id));
		const stored = await row(first);
		expect(stored.tokenHash).toMatch(/^[a-f0-9]{64}$/);
		expect(JSON.stringify(stored)).not.toContain(first.refreshToken.split('.')[1]);
		await app.close();
		await boot();
		const second = (await post('refresh', credential(first)).expect(201)).body;
		const rotated = await row(second);
		expect(rotated.tokenHash).not.toBe(stored.tokenHash);
		expect(rotated.usedTokenHashes).toEqual([stored.tokenHash]);
		const indexes = await attempts.collection.indexes();
		expect(indexes.find((index) => index.key.expiresAt)?.expireAfterSeconds).toBe(0);
	});

	it('counts concurrent login attempts atomically', async () => {
		const limit = app.get(NativeSessionRateLimitService);
		const results = await Promise.allSettled(
			Array.from({ length: 40 }, () => limit.consumeLoginAttempt('203.0.113.20', 'same-patient')),
		);
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(5);
		for (const result of results) if (result.status === 'rejected') expect(result.reason.status).toBe(429);
		const counts = (await attempts.find().lean<any[]>()).map((record) => record.count).sort((a, b) => a - b);
		expect(counts).toEqual([20, 40]);
	});

	it('lets exactly one of concurrent refreshes rotate and revokes the replayed session', async () => {
		await patient();
		for (let round = 0; round < 3; round++) {
			await attempts.deleteMany({});
			const first = await signIn();
			const results = await Promise.all(Array.from({ length: 8 }, () => post('refresh', credential(first))));
			const winners = results.filter((result) => result.status === 201);
			expect(winners).toHaveLength(1);
			expect(results.filter((result) => result.status === 401)).toHaveLength(7);
			expect((await row(first)).revokedAt).toBeInstanceOf(Date);
			expect((await row(first)).usedTokenHashes).toHaveLength(1);
			await post('refresh', credential(winners[0].body)).expect(401);
		}
	});

	it('revokes the session when a rotated credential is replayed', async () => {
		await patient();
		const first = await signIn();
		const second = (await post('refresh', credential(first)).expect(201)).body;
		await post('refresh', credential(first)).expect(401);
		await post('refresh', credential(second)).expect(401);
		expect((await row(second)).revokedAt).toBeInstanceOf(Date);
	});

	it('gives one rejection for wrong password, unknown, disabled, deleted and staff accounts', async () => {
		await patient('active-patient');
		await patient('blocked-patient', { memberStatus: 'BLOCK' });
		await patient('deleted-patient', { memberStatus: 'DELETE' });
		await patient('staff-member', { memberType: 'DOCTOR' });
		const bodies = [];
		for (const [memberNick, memberPassword] of [
			['active-patient', 'WrongPassword1'],
			['unknown-patient', password],
			['blocked-patient', password],
			['deleted-patient', password],
			['staff-member', password],
		])
			bodies.push((await post('login', { memberNick, memberPassword }).expect(401)).body);
		expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
		expect(await sessions.countDocuments()).toBe(0);
	});

	it('revokes on refresh after the account is disabled', async () => {
		const account = await patient();
		const first = await signIn();
		await members.updateOne({ _id: account._id }, { $set: { memberStatus: 'BLOCK' } });
		await post('refresh', credential(first)).expect(401);
		expect((await row(first)).revokedAt).toBeInstanceOf(Date);
	});

	it.each([
		['idle', { updatedAt: new Date(Date.now() - SESSION_IDLE_MS - 1000) }],
		['absolute', { expiresAt: new Date(Date.now() - 1000) }],
	])('rejects refresh after %s expiry', async (_kind, change) => {
		await patient();
		const first = await signIn();
		await sessions.collection.updateOne({ _id: new Types.ObjectId(first.refreshToken.slice(0, 24)) }, { $set: change });
		await post('refresh', credential(first)).expect(401);
	});

	it('logs out twice with the same generic success', async () => {
		await patient();
		const first = await signIn();
		await post('logout', credential(first)).expect(201, { success: true });
		const revokedAt = (await row(first)).revokedAt;
		await post('logout', credential(first)).expect(201, { success: true });
		expect((await row(first)).revokedAt).toEqual(revokedAt);
		await post('refresh', credential(first)).expect(401);
	});

	it('revokes native sessions when the password changes', async () => {
		await patient();
		const first = await signIn();
		const other = await signIn();
		const changed = await gql(
			`mutation { changeMyAccountPassword(input:{currentPassword:"${password}", newPassword:"ChangedPassword1"}) { accessToken } }`,
			first.accessToken,
		);
		expect(changed.body.errors).toBeUndefined();
		await post('refresh', credential(first)).expect(401);
		await post('refresh', credential(other)).expect(401);
	});

	it('leaves the browser cookie session working without exposing a refresh credential', async () => {
		await patient();
		const login = await gql(
			`mutation { login(input:{memberNick:"native-patient", memberPassword:"${password}"}) { accessToken } }`,
		);
		expect(login.body.errors).toBeUndefined();
		const cookie = login.headers['set-cookie'][0];
		expect(cookie).toContain('HttpOnly');
		const value = cookie.split(';')[0];
		expect(JSON.stringify(login.body)).not.toContain(decodeURIComponent(value.split('=')[1]));
		const refreshed = await gql('mutation { refreshSession { accessToken } }', undefined, value);
		expect(refreshed.body.errors).toBeUndefined();
		const next = refreshed.headers['set-cookie'][0].split(';')[0];
		const out = await gql('mutation { logoutSession }', refreshed.body.data.refreshSession.accessToken, next);
		expect(out.body.data.logoutSession).toBe(true);
	});

	it('recognizes forwarded HTTPS only through the configured proxy hop', async () => {
		await patient();
		const body = { memberNick: 'native-patient', memberPassword: password };
		process.env.NODE_ENV = 'production';
		await post('login', body).expect(403);
		await post('login', body).set('X-Forwarded-Proto', 'http').expect(403);
		await post('login', body).set('X-Forwarded-Proto', 'https').expect(201);
		await attempts.deleteMany({});
		// With one trusted hop the client address is the right-most entry; spoofed entries to its left are ignored.
		for (let n = 0; n < 5; n++)
			await post('login', body)
				.set('X-Forwarded-Proto', 'https')
				.set('X-Forwarded-For', `198.51.100.${n}, 203.0.113.30`)
				.expect(201);
		await post('login', body)
			.set('X-Forwarded-Proto', 'https')
			.set('X-Forwarded-For', '198.51.100.99, 203.0.113.30')
			.expect(429);
	});

	it('answers parser and validation failures without echoing input or internals', async () => {
		const secret = 'PrivateValue123';
		const responses = [
			await post('login', { memberNick: 'native-patient', memberPassword: secret.repeat(700) }).expect(413),
			await post('login', {} as object)
				.set('Content-Type', 'application/json')
				.send(`{"memberPassword":"${secret}"`)
				.expect(400),
			await post('login', {})
				.set('Content-Type', 'application/json; charset=latin1')
				.send(`{"memberPassword":"${secret}"}`)
				.expect(415),
			await request(app.getHttpServer())
				.post('/mobile/session/login')
				.set('Content-Type', 'application/json')
				.set('Content-Encoding', 'compress')
				.send(`{"memberPassword":"${secret}"}`)
				.expect(415),
			await post('login', { memberNick: 'native-patient', memberPassword: secret, memberType: 'ADMIN' }).expect(400),
			await post('refresh', { refreshToken: secret }).expect(400),
		];
		for (const response of responses) {
			expect(response.headers['content-type']).toContain('application/json');
			expect(response.text).not.toContain(secret);
			expect(response.text).not.toContain('node_modules');
		}
	});
});
