/**
 * Login/refresh payload types. Hono validates the body with zod; these interfaces
 * only describe the shaped input the service facade accepts (ADR-010).
 */
export interface LoginDto {
  email: string;
  password: string;
}

export interface RefreshDto {
  refresh_token: string;
}
