import { createHmac } from 'crypto';
import { HttpException, HttpStatus, Injectable, InternalServerErrorException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

interface AttemptRecord {
	_id: string;
	count: number;
	expiresAt: Date;
}

const WINDOW_MS = 15 * 60 * 1000;
const NETWORK_LIMIT = 20;
const ACCOUNT_NETWORK_LIMIT = 5;

@Injectable()
export class NativeSessionRateLimitService {
	constructor(@InjectModel('NativeSessionAttempt') private readonly attempts: Model<AttemptRecord>) {}

	private secret(): string {
		const secret = process.env.NATIVE_SESSION_RATE_LIMIT_SECRET;
		if (!secret || secret.length < 32) throw new InternalServerErrorException('Native session configuration is unavailable');
		return secret;
	}

	private key(scope: string, value: string, bucket: number): string {
		return createHmac('sha256', this.secret()).update(`${scope}\u0000${value}\u0000${bucket}`).digest('hex');
	}

	private async consume(key: string, limit: number, expiresAt: Date): Promise<void> {
		let record: AttemptRecord;
		try {
			record = await this.attempts
				.findOneAndUpdate(
					{ _id: key },
					{ $inc: { count: 1 }, $setOnInsert: { expiresAt } },
					{ upsert: true, new: true, setDefaultsOnInsert: true },
				)
				.lean()
				.exec();
		} catch {
			throw new InternalServerErrorException('Session service is unavailable');
		}
		if (record.count > limit) throw new HttpException('Too many login attempts', HttpStatus.TOO_MANY_REQUESTS);
	}

	public async consumeLoginAttempt(networkAddress: string, patientNickname: string): Promise<void> {
		const now = Date.now();
		const bucket = Math.floor(now / WINDOW_MS);
		const expiresAt = new Date((bucket + 2) * WINDOW_MS);
		const network = networkAddress.trim() || 'unknown';
		const nickname = patientNickname.trim().toLowerCase();
		await this.consume(this.key('network', network, bucket), NETWORK_LIMIT, expiresAt);
		await this.consume(this.key('account-network', `${network}\u0000${nickname}`, bucket), ACCOUNT_NETWORK_LIMIT, expiresAt);
	}
}
