import { AdminService } from '../admin/admin.service';
import { ArticleService } from './article.service';
import { DoctorService } from '../doctor/doctor.service';

describe('List search treats text literally', () => {
	const list = async (method: string, service: any, modelName: string) => {
		const aggregate = jest.fn((_pipeline: any[]) => ({ exec: async () => [{ list: [], metaCounter: [] }] }));
		const target = Object.assign(Object.create(service.prototype), { [modelName]: { aggregate } });
		await target[method](
			...(method === 'getDoctors'
				? [{ search: { text: ' (a+)+. ' }, page: 1, limit: 10 }]
				: [undefined, { search: { text: ' (a+)+. ' }, page: 1, limit: 10 }]),
		);
		return aggregate.mock.calls[0][0][0].$match.$or[0];
	};

	it.each([
		['getArticles', ArticleService, 'articleModel'],
		['getDoctors', DoctorService, 'doctorModel'],
	])('escapes regular expression characters in %s', async (method, service, modelName) => {
		const [regex] = Object.values<RegExp>(await list(method, service, modelName));
		expect(regex.test('Notes on (A+)+. today')).toBe(true);
		expect(regex.test('aaaa')).toBe(false);
	});

	it('escapes staff search text the same way', () => {
		const match: any = {};
		(AdminService.prototype as any).shapeArticleMatchQuery(match, { text: '.*' });
		expect(match.$or[0].articleTitle.test('anything')).toBe(false);
		expect(match.$or[0].articleTitle.test('a .* b')).toBe(true);
	});
});
