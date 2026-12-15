/**
 * Sending email (P4.3). Like Laravel's Mail facade with the SMTP driver:
 * any provider with SMTP works (Resend, Postmark, Amazon SES, Brevo, …).
 *
 *   SMTP_URL    smtps://user:password@smtp.example.com:465
 *   EMAIL_FROM  "Dead Stock Clearance <reports@example.com>"
 *
 * Without SMTP_URL in development, emails are not sent but saved to `.emails/`
 * (like Laravel's `log` mail driver) so they can be opened in a browser.
 * In production a missing setting is an error, never a silent "sent".
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nodemailer, { type Transporter } from "nodemailer";
import { APP_NAME } from "./brand";

export interface EmailMessage {
	to: string;
	subject: string;
	html: string;
	text: string;
}

export interface SendResult {
	messageId: string;
	/** Set when the email was saved to the dev outbox instead of sent. */
	savedTo?: string;
}

/** Replaceable in tests. */
export type SendEmail = (message: EmailMessage) => Promise<SendResult>;

export const OUTBOX_DIR = path.resolve(".emails");

let smtp: Transporter | null = null;

export const sendEmail: SendEmail = async (message) => {
	const url = process.env.SMTP_URL;
	const production = process.env.NODE_ENV === "production";

	if (!url) {
		if (production) throw new Error("Email is not configured: SMTP_URL is not set");
		return saveToOutbox(message);
	}
	const from = process.env.EMAIL_FROM;
	if (!from) throw new Error("Email is not configured: EMAIL_FROM is not set");

	smtp ??= nodemailer.createTransport(url);
	const info = await smtp.sendMail({ from, ...message });
	return { messageId: info.messageId };
};

async function saveToOutbox(message: EmailMessage): Promise<SendResult> {
	const builder = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
	const info = await builder.sendMail({ from: `${APP_NAME} <no-reply@localhost>`, ...message });
	await mkdir(OUTBOX_DIR, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const base = path.join(OUTBOX_DIR, `${stamp}-${message.to.replace(/[^a-z0-9.@-]/gi, "_")}`);
	await writeFile(`${base}.eml`, info.message as Buffer);
	await writeFile(`${base}.html`, message.html);
	return { messageId: info.messageId, savedTo: `${base}.html` };
}
