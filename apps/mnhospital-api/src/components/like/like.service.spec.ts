import { Types } from 'mongoose';
import { LikeService } from './like.service';
import { LikeGroup } from './enums/like.enum';

describe('Concurrent like toggles', () => {
	const input = { memberId: new Types.ObjectId(), likeRefId: new Types.ObjectId(), likeGroup: LikeGroup.MEMBER };
	const service = (error: object) =>
		new LikeService({
			findOneAndDelete: () => ({ exec: async () => null }),
			create: async () => Promise.reject(error),
		} as any);

	it('changes no counter when another request created the same like first, even if it is already removed', async () => {
		await expect(service({ code: 11000 }).toggleLike(input as any)).resolves.toBe(0);
	});

	it('still reports other write failures', async () => {
		await expect(service(new Error('write failed')).toggleLike(input as any)).rejects.toMatchObject({ status: 400 });
	});
});
