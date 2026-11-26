import { Schema } from 'mongoose';

// Fixed-window counters are shared through MongoDB. The key is an HMAC digest;
// raw network addresses and patient nicknames never enter this collection.
const NativeSessionAttemptSchema = new Schema(
	{
		_id: { type: String, required: true },
		count: { type: Number, required: true, default: 0 },
		expiresAt: { type: Date, required: true, index: { expires: 0 } },
	},
	{ versionKey: false, collection: 'nativeSessionAttempts' },
);

export default NativeSessionAttemptSchema;
