'use strict';

const { z } = require('zod');
const { SIZES } = require('./db');

const sizeEnum = z.enum(SIZES);
const nonNegMoney = z.number().finite().min(0).max(10_000_000);
const posMoney = z.number().finite().gt(0).max(10_000_000);

const passwordSchema = z
  .string()
  .min(10, 'كلمة المرور يجب أن تكون 10 أحرف على الأقل')
  .max(128)
  .refine((v) => /[a-zA-Z]/.test(v) && /\d/.test(v), {
    message: 'كلمة المرور يجب أن تحتوي على أحرف وأرقام',
  });

const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .regex(/^[a-zA-Z0-9._-]+$/, 'اسم المستخدم يقبل أحرف إنجليزية وأرقام و . _ - فقط');

const loginSchema = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(128),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: passwordSchema,
  })
  .strict();

const createStationSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(40)
      .regex(/^[a-z0-9-]+$/, 'الرمز يقبل أحرف صغيرة وأرقام وشرطة فقط'),
    adminUsername: usernameSchema,
    adminFullName: z.string().trim().min(2).max(80),
    adminPassword: passwordSchema,
  })
  .strict();

const updateStationStatusSchema = z
  .object({
    status: z.enum(['active', 'suspended']),
  })
  .strict();

const createUserSchema = z
  .object({
    username: usernameSchema,
    fullName: z.string().trim().min(2).max(80),
    role: z.enum(['station_admin', 'cashier']),
    password: passwordSchema,
  })
  .strict();

const updateUserStatusSchema = z
  .object({
    isActive: z.boolean(),
  })
  .strict();

const priceListSchema = z
  .array(
    z
      .object({
        size: sizeEnum,
        retailPrice: nonNegMoney,
        wholesalePrice: nonNegMoney,
      })
      .strict()
  )
  .length(SIZES.length);

const updatePricesSchema = z
  .object({
    prices: priceListSchema,
  })
  .strict();

const createMerchantSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    phone: z.string().trim().max(30).optional().default(''),
  })
  .strict();

const updateMerchantPricesSchema = z
  .object({
    prices: z
      .array(
        z
          .object({
            size: sizeEnum,
            price: nonNegMoney,
          })
          .strict()
      )
      .length(SIZES.length),
  })
  .strict();

const createSaleSchema = z
  .object({
    type: z.enum(['مفرق', 'تاجر']),
    merchantId: z.string().min(1).max(80).nullable().optional(),
    items: z
      .array(
        z
          .object({
            size: sizeEnum,
            qty: z.number().int().min(1).max(10_000),
          })
          .strict()
      )
      .min(1)
      .max(SIZES.length),
    cashPaid: nonNegMoney,
    visaPaid: nonNegMoney,
  })
  .strict();

const createPaymentSchema = z
  .object({
    merchantId: z.string().min(1).max(80),
    cashAmount: nonNegMoney,
    visaAmount: nonNegMoney,
  })
  .strict();

const createExpenseSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    amount: posMoney,
    method: z.enum(['نقد', 'فيزا']),
  })
  .strict();

const createTankReadingSchema = z
  .object({
    amount: nonNegMoney,
  })
  .strict();

module.exports = {
  loginSchema,
  changePasswordSchema,
  createStationSchema,
  updateStationStatusSchema,
  createUserSchema,
  updateUserStatusSchema,
  updatePricesSchema,
  createMerchantSchema,
  updateMerchantPricesSchema,
  createSaleSchema,
  createPaymentSchema,
  createExpenseSchema,
  createTankReadingSchema,
};
