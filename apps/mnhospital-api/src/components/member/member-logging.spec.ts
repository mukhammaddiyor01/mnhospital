import { MemberResolver } from './member.resolver';
import { MemberService } from './member.service';

describe('Patient account logging', () => {
	let log: jest.SpyInstance;
	beforeEach(() => (log = jest.spyOn(console, 'log').mockImplementation()));
	afterEach(() => log.mockRestore());

	it('does not log the duplicated nickname or phone when signup fails', async () => {
		const duplicate = Object.assign(new Error('E11000 dup key: { memberPhone: "+998900000001" }'), { code: 11000 });
		const service = Object.assign(Object.create(MemberService.prototype), {
			authService: { hashPassword: async () => 'hash' },
			memberModel: { create: async () => Promise.reject(duplicate) },
		});
		await expect(service.signup({ memberNick: 'private-nick', memberPassword: 'FixturePass1' })).rejects.toMatchObject({
			status: 400,
		});
		expect(JSON.stringify(log.mock.calls)).not.toContain('998900000001');
	});

	it('does not log the viewer ID on profile reads', async () => {
		const resolver = new MemberResolver({ getMember: async () => null } as any);
		await resolver.getMember('507f1f77bcf86cd799439011', '507f191e810c19729de860ea' as any);
		expect(JSON.stringify(log.mock.calls)).not.toContain('507f191e810c19729de860ea');
	});
});
