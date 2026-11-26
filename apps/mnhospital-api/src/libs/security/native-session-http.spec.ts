import { configureTrustedProxy } from './native-session-http';

describe('Native session proxy configuration', () => {
	const original = process.env.NATIVE_SESSION_TRUST_PROXY_HOPS;
	afterEach(() => {
		if (original === undefined) delete process.env.NATIVE_SESSION_TRUST_PROXY_HOPS;
		else process.env.NATIVE_SESSION_TRUST_PROXY_HOPS = original;
	});

	it('uses an explicit bounded proxy hop count', () => {
		const set = jest.fn();
		process.env.NATIVE_SESSION_TRUST_PROXY_HOPS = '1';
		configureTrustedProxy({ set } as any);
		expect(set).toHaveBeenCalledWith('trust proxy', 1);
	});

	it.each(['0', '4', 'all', '-1'])('rejects unsafe trust proxy value %s', (value) => {
		process.env.NATIVE_SESSION_TRUST_PROXY_HOPS = value;
		expect(() => configureTrustedProxy({ set: jest.fn() } as any)).toThrow(
			'NATIVE_SESSION_TRUST_PROXY_HOPS must be an integer from 1 to 3',
		);
	});
});
