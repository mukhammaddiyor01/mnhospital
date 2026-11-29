import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import ObjectId = Types.ObjectId;
import { Message } from '../../libs/enums/common.enum';
import { Member } from '../member/dto/member';
import { Patient, Patients } from './dto/patient';
import { AdminPatientInquiry, PatientProfileInput } from './dto/patient.input';
import { MemberStatus, MemberType } from '../member/enums/member.enum';
import { searchRegex } from '../../libs/search-regex';

@Injectable()
export class PatientService {
	constructor(@InjectModel('Patient') private readonly patientModel: Model<Patient>, @InjectModel('Member') private readonly memberModel?: Model<Member>) {}

	public async createProfile(memberId: ObjectId, input: PatientProfileInput): Promise<Patient> {
		const existing = await this.patientModel.findOne({ memberId }).exec();
		if (existing) throw new BadRequestException(Message.CREATE_FAILED);

		return await this.patientModel.create({
			...input,
			memberId,
			memberType: MemberType.PATIENT,
			memberStatus: MemberStatus.ACTIVE,
		});
	}

	public async getMyProfile(memberId: ObjectId): Promise<Patient> {
		const result = await this.patientModel
			.findOne({ memberId, memberStatus: MemberStatus.ACTIVE, deletedAt: { $exists: false } })
			.exec();
		if (!result) throw new InternalServerErrorException(Message.NO_DATA_FOUND);
		return result;
	}

	public async updateMyProfile(memberId: ObjectId, input: PatientProfileInput): Promise<Patient> {
		const result = await this.patientModel
			.findOneAndUpdate(
				{ memberId, memberStatus: MemberStatus.ACTIVE, deletedAt: { $exists: false } },
				{ $set: input },
				{ new: true, runValidators: true },
			)
			.exec();
		if (!result) throw new InternalServerErrorException(Message.UPDATE_FAILED);
		return result;
	}

	public async updateStatusByAdmin(patientId: ObjectId, memberStatus: MemberStatus): Promise<Patient> {
		const patient = await this.patientModel
			.findOne({ _id: patientId, memberType: MemberType.PATIENT, deletedAt: { $exists: false } })
			.exec();
		if (!patient) throw new InternalServerErrorException('Patient was not found');

		const updateData: Record<string, unknown> = { memberStatus };
		if (memberStatus === MemberStatus.DELETE) updateData.deletedAt = new Date();

		const result = await this.patientModel
			.findOneAndUpdate({ _id: patientId, memberType: MemberType.PATIENT }, { $set: updateData }, { new: true, runValidators: true })
			.exec();
		if (!result) throw new InternalServerErrorException('Patient status update failed');
		return result;
	}

	public async getPatientsByAdmin(input: AdminPatientInquiry): Promise<Patients> {
		const match: Record<string, unknown> = { memberType: MemberType.PATIENT };
		if (input.memberStatus) match.memberStatus = input.memberStatus;
		if (input.text) {
			const pattern = searchRegex(input.text);
			match.$or = [{ patientNick: pattern }, { patientFullName: pattern }, { patientIdNumber: pattern }];
		}

		const result = await this.patientModel
			.aggregate([
				{ $match: match },
				{ $sort: { createdAt: -1 } },
				{
					$facet: {
						list: [{ $skip: (input.page - 1) * input.limit }, { $limit: input.limit }],
						metaCounter: [{ $count: 'total' }],
					},
				},
			])
			.exec();
		return result[0] ?? { list: [], metaCounter: [] };
	}

	public async getPatientByAdmin(patientId: ObjectId): Promise<Patient> {
		const patient = await this.patientModel.findOne({ _id: patientId, memberType: MemberType.PATIENT }).exec();
		if (!patient) throw new InternalServerErrorException('Patient was not found');
		return patient;
	}

	public async resolveProfileId(memberId: ObjectId): Promise<ObjectId> {
		const profile = await this.patientModel.findOne({ memberId }).exec();
		if (profile) {
			if (profile.memberStatus !== MemberStatus.ACTIVE || profile['deletedAt']) throw new BadRequestException('Patient profile is unavailable');
			return profile._id;
		}
		const member = await this.memberModel.findOne({ _id: memberId, memberType: MemberType.PATIENT, memberStatus: MemberStatus.ACTIVE, deletedAt: { $exists: false } })
			.select('memberFullName').lean().exec();
		if (!member) throw new BadRequestException('Active patient account is required');
		const created = await this.patientModel.findOneAndUpdate({ memberId },
			{ $setOnInsert: { memberId, memberType: MemberType.PATIENT, memberStatus: MemberStatus.ACTIVE, patientFullName: member.memberFullName || '' } },
			{ new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }).exec();
		if (created.memberStatus !== MemberStatus.ACTIVE || created['deletedAt']) throw new BadRequestException('Patient profile is unavailable');
		return created._id;
	}
}
