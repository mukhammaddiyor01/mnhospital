import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as express from 'express';

export function configureRequestParsers(app: INestApplication): void {
	app.use('/mobile/session', express.json({ limit: '8kb', strict: true }));
	app.use(express.json({ limit: '100kb', strict: true }));
	app.use(express.urlencoded({ extended: true, limit: '100kb' }));
	app.use((error: any, _request: express.Request, response: express.Response, next: express.NextFunction) => {
		if (error?.type === 'entity.too.large') return response.status(413).json({ statusCode: 413, message: 'Request is too large' });
		if (error instanceof SyntaxError && (error as any).type === 'entity.parse.failed')
			return response.status(400).json({ statusCode: 400, message: 'Invalid JSON request' });
		// Other body-parser failures quote request headers and would be logged with a stack by the default handler.
		if (typeof error?.type === 'string' && error.status >= 400 && error.status < 500)
			return response.status(error.status).json({ statusCode: error.status, message: 'Invalid request' });
		return next(error);
	});
}

export function configureTrustedProxy(app: NestExpressApplication): void {
	const value = process.env.NATIVE_SESSION_TRUST_PROXY_HOPS;
	if (value === undefined || value === '') return;
	if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 3)
		throw new Error('NATIVE_SESSION_TRUST_PROXY_HOPS must be an integer from 1 to 3');
	app.set('trust proxy', Number(value));
}
