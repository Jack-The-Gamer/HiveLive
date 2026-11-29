import { z } from "zod";

export const ROLES = ["ADMIN", "MEMBER"] as const;
export type Role = (typeof ROLES)[number];

export const usernameSchema = z
  .string()
  .trim()
  .min(3, "Username must be at least 3 characters")
  .max(32, "Username must be at most 32 characters")
  .regex(/^[a-zA-Z0-9_.-]+$/, "Use letters, numbers, dots, dashes or underscores")
  // Usernames are case-insensitive: "Admin" and "admin" are the same account.
  .toLowerCase();

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(256, "Password is too long");

/** First-run: creates the admin account. Only allowed while no users exist. */
export const setupRequestSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  acknowledgeResponsibility: z.literal(true, {
    error: "You must accept responsibility for the sources you configure",
  }),
});
export type SetupRequest = z.infer<typeof setupRequestSchema>;

export const loginRequestSchema = z.object({
  username: z.string().trim().toLowerCase().min(1, "Enter your username"),
  password: z.string().min(1, "Enter your password"),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** The only user shape that ever leaves the API. */
export interface PublicUser {
  id: string;
  username: string;
  role: Role;
}

export interface AuthStatus {
  setupRequired: boolean;
  /** Who this browser is signed in as, or null. (Answered without a 401, so signed-out pages log no errors.) */
  user: PublicUser | null;
  /** The signed-in admin hasn't finished first-run setup (addendum 2, phase E). Always false for members. */
  firstRun: boolean;
}
