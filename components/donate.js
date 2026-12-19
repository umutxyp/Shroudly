/*
 * Supporting Shroudly: the PayPal campaign (donate.json, also read by the
 * Android app's Support.kt and its test, so both show the same).
 */

import DATA from './donate.json';

export const PAYPAL_URL = DATA.paypal;
export const PAYPAL_QR = './donate/paypal-qr.png';

/* Countries from where PayPal takes no donation: Shroudly does not bring it
 * up there by itself. */
export const canPayFrom = (country) => !DATA.noPay.includes(String(country || '').toUpperCase());
