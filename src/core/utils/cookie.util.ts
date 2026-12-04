import { Response } from 'express';

export const AUTH_COOKIE_NAME = 'erp_token';

// Secure cookies are dropped by browsers on plain http://localhost.
// Opt in with COOKIE_SECURE=true (needed for HTTPS / cross-site deployments).
const useSecureCookies = process.env.COOKIE_SECURE === "true";

export const setAuthCookie = (res: Response, token: string) => {
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: useSecureCookies,
    sameSite: useSecureCookies ? 'none' : 'lax',
    maxAge: 4 * 60 * 60 * 1000, // 4 hours
    path: '/',
  });
}

export const clearAuthCookie = (res: Response) => {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    secure: useSecureCookies,
    sameSite: useSecureCookies ? 'none' : 'lax',
    path: '/',
  });
}