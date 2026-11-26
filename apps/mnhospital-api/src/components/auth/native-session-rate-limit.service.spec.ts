import { NativeSessionRateLimitService } from './native-session-rate-limit.service';

describe('Native session distributed login limit', () => {
	const originalSecret = process.env.NATIVE_SESSION_RATE_LIMIT_SECRET;
	let records: Map<string, { _id: string; count: number; expiresAt: Date }>;
	let model: any;
	let service: NativeSessionRateLimitService;

	beforeEach(() => {
		process.env.NATIVE_SESSION_RATE_LIMIT_SECRET = 'native-session-test-secret-that-is-at-least-32-characters';
		records = new Map();
		model = {
			findOneAndUpdate: jest.fn((filter, update) => {
				const current = records.get(filter._id) ?? {
					_id: filter._id,
					count: 0,
					expiresAt: update.$setOnInsert.expiresAt,
				};
				current.count += update.$inc.count;
				records.set(filter._id, current);
				const query: any = { lean: () => query, exec: async () => ({ ...current }) };
				return query;
			}),
		};
		service = new NativeSessionRateLimitService(model);
	});
	afterAll(() => {
		if (originalSecret === undefined) delete process.env.NATIVE_SESSION_RATE_LIMIT_SECRET;
		else process.env.NATIVE_SESSION_RATE_LIMIT_SECRET = originalSecret;
	});

	it('limits one account and network without persisting either raw value', async () => {
		for (let attempt = 0; attempt < 5; attempt++)
			await expect(service.consumeLoginAttempt('203.0.113.10', 'PatientNick')).resolves.toBeUndefined();
		await expect(service.consumeLoginAttempt('203.0.113.10', 'patientnick')).rejects.toMatchObject({ status: 429 });
		expect(records.size).toBe(2);
		for (const [key, value] of records) {
			expect(key).toMatch(/^[a-f0-9]{64}$/);
			expect(JSON.stringify(value)).not.toContain('203.0.113.10');
			expect(JSON.stringify(value)).not.toContain('patientnick');
		}
	});

	it('shares a broader network limit across account names', async () => {
		for (let attempt = 0; attempt < 20; attempt++)
			await service.consumeLoginAttempt('203.0.113.11', `patient-${attempt}`);
		await expect(service.consumeLoginAttempt('203.0.113.11', 'another-patient')).rejects.toMatchObject({ status: 429 });
	});

	it('fails closed when the server secret is absent or persistence fails', async () => {
		delete process.env.NATIVE_SESSION_RATE_LIMIT_SECRET;
		await expect(service.consumeLoginAttempt('203.0.113.12', 'patient')).rejects.toMatchObject({ status: 500 });
		process.env.NATIVE_SESSION_RATE_LIMIT_SECRET = 'native-session-test-secret-that-is-at-least-32-characters';
		model.findOneAndUpdate.mockImplementationOnce(() => { throw new Error('private database detail'); });
		await expect(service.consumeLoginAttempt('203.0.113.12', 'patient')).rejects.toMatchObject({
			status: 500,
			message: 'Session service is unavailable',
		});
	});
});
