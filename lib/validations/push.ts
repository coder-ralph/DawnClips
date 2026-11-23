import { z } from "zod";

/** What PushSubscription.toJSON() gives the browser. The endpoint must be an https URL of the browser's push service. */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((value) => value.startsWith("https://"), { message: "Push endpoints are https." }),
  keys: z.object({
    p256dh: z.string().min(20).max(256),
    auth: z.string().min(8).max(128),
  }),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
});
