// دارنا — platform settings in ONE place (demo build). Change the commission here only.
// A real backend (Supabase / Firebase / own server) should read the same values server-side,
// because a rate kept only on the phone can be edited by anyone.

/** Darna's platform commission on every piece sold, as a fraction of the item price (5% = 0.05). Delivery is not commissioned. */
export const PLATFORM_COMMISSION_RATE = 0.05;
export const APP_NAME = 'دارنا';
export const CURRENCY = 'DZD';
/** The only payment method of the in-app order flow for now. */
export const PAYMENT_METHOD = Object.freeze({ code: 'COD', label: 'الدفع عند الاستلام' });
export const MAX_QTY = 10;
