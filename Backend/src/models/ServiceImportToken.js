const mongoose = require('mongoose');

const serviceImportTokenSchema = new mongoose.Schema(
  {
    tokenHash: {
      type: String,
      required: [true, 'Token hash is required'],
      unique: true,
      index: true,
      trim: true,
    },
    invoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GarageInvoice',
      required: [true, 'Invoice ID is required'],
      index: true,
    },
    serviceRecordId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ServiceRecord',
      default: null,
    },
    vehicleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vehicle',
      required: [true, 'Vehicle ID is required'],
      index: true,
    },
    garageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Garage ID is required'],
      index: true,
    },
    status: {
      type: String,
      enum: {
        values: ['active', 'imported', 'revoked', 'expired'],
        message: '{VALUE} is not a valid service import token status',
      },
      default: 'active',
      index: true,
    },
    expiresAt: {
      type: Date,
      required: [true, 'Expiration date is required'],
      index: true,
    },
    usedAt: {
      type: Date,
      default: null,
    },
    usedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

serviceImportTokenSchema.index({ invoiceId: 1, status: 1, createdAt: -1 });

const ServiceImportToken = mongoose.model('ServiceImportToken', serviceImportTokenSchema);

module.exports = ServiceImportToken;
