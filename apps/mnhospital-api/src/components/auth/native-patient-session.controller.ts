import {
	BadRequestException,
	Body,
	CanActivate,
	Controller,
	ExecutionContext,
	ForbiddenException,
	HttpException,
	Injectable,
	InternalServerErrorException,
	NotFoundException,
	Post,
	Req,
	UnauthorizedException,
	UnsupportedMediaTypeException,
	UseGuards,
	UsePipes,
	ValidationPipe,
} from '@nestjs/common';
import { IsNotEmpty, IsString, Matches } from 'class-validator';
import { Request, Response } from 'express';
import { LoginInput } from '../member/dto/member.input';
import { MemberService } from '../member/member.service';
import { AuthService } from './auth.service';
import { NativeSessionRateLimitService } from './native-session-rate-limit.service';

class NativeCredentialInput {
	@IsString()
	@IsNotEmpty()
	@Matches(/^[a-f0-9]{24}\.[A-Za-z0-9_-]{43}$/)
	refreshToken: string;

	@IsString()
	@IsNotEmpty()
	@Matches(/^[^\s]+\.[^\s]+\.[^\s]+$/)
	previousAccessToken: string;
}

@Injectable()
export class NativePatientSessionGuard implements CanActivate {
	canActivate(context: ExecutionContext): boolean {
		const req = context.switchToHttp().getRequest<Request>();
		const res = context.switchToHttp().getResponse<Response>();
		res.setHeader('Cache-Control', 'no-store');
		res.setHeader('Pragma', 'no-cache');
		if (process.env.NATIVE_PATIENT_SESSION_ENABLED !== 'true') throw new NotFoundException();
		if (process.env.NODE_ENV === 'production' && !req.secure) throw new ForbiddenException('Secure transport is required');
		if (req.headers.origin || req.headers.cookie) throw new ForbiddenException('Invalid session request');
		if (Object.keys(req.query ?? {}).length) throw new BadRequestException('Invalid session request');
		if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(String(req.headers['content-type'] ?? '')))
			throw new UnsupportedMediaTypeException('JSON is required');
		return true;
	}
}

@Controller('mobile/session')
@UseGuards(NativePatientSessionGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class NativePatientSessionController {
	constructor(
		private readonly members: MemberService,
		private readonly auth: AuthService,
		private readonly rateLimit: NativeSessionRateLimitService,
	) {}

	@Post('login')
	async login(@Body() input: LoginInput, @Req() request: Request) {
		await this.rateLimit.consumeLoginAttempt(request.ip, input.memberNick);
		let profile;
		try {
			profile = await this.members.login({ memberNick: input.memberNick, memberPassword: input.memberPassword });
		} catch (error) {
			if (error instanceof InternalServerErrorException) throw new UnauthorizedException('Invalid patient credentials');
			if (error instanceof HttpException) throw error;
			throw new InternalServerErrorException('Session service is unavailable');
		}
		const session = await this.auth.startSession(profile);
		return {
			accessToken: session.accessToken,
			refreshToken: session.refreshToken,
			accessExpiresAt: await this.auth.accessTokenExpiresAt(session.accessToken),
			refreshIdleExpiresAt: session.cookieExpiresAt,
			sessionExpiresAt: session.expiresAt,
			patientId: String(profile._id),
		};
	}

	@Post('refresh')
	async refresh(@Body() input: NativeCredentialInput) {
		let session;
		try {
			session = await this.auth.refreshNativePatientSession(input.refreshToken, input.previousAccessToken);
		} catch (error) {
			if (error instanceof HttpException && [401, 403].includes(error.getStatus()))
				throw new UnauthorizedException('Invalid patient session');
			throw error;
		}
		return {
			accessToken: session.accessToken,
			refreshToken: session.refreshToken,
			accessExpiresAt: await this.auth.accessTokenExpiresAt(session.accessToken),
			refreshIdleExpiresAt: session.cookieExpiresAt,
			sessionExpiresAt: session.expiresAt,
		};
	}

	@Post('logout')
	async logout(@Body() input: NativeCredentialInput) {
		try {
			await this.auth.logoutNativePatientSession(input.refreshToken, input.previousAccessToken);
		} catch (error) {
			if (error instanceof HttpException && [401, 403].includes(error.getStatus()))
				throw new UnauthorizedException('Invalid patient session');
			throw error;
		}
		return { success: true };
	}
}
