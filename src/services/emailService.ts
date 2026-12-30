import nodemailer from "nodemailer";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { generateWelcomeEmail } from "../templates/welcomeEmail";
import { recordActivity, SITE_INBOX } from "./activityLog";

// Masks the local part of an email so logs don't contain plaintext PII, e.g. "j***@example.com"
const maskEmail = (email: string): string => {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  return `${local.charAt(0)}***@${domain}`;
};

// Create SESv2 client
const sesClient = new SESv2Client({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

// Nodemailer transporter configured for SESv2
const transporter = nodemailer.createTransport({
  SES: { sesClient, SendEmailCommand },
});

// Generic send email function
/**
 * Sends one email. With unsubscribeUrl, it also gets the List-Unsubscribe headers that let
 * mail apps offer one-click unsubscribing (RFC 8058); the URL must accept that POST.
 */
export const sendEmail = async (to: string, subject: string, html: string, { unsubscribeUrl }: { unsubscribeUrl?: string } = {}) => {
  // Local testing (npm run dev:local) logs emails instead of sending them.
  if (process.env.DISABLE_EMAIL === "true") {
    console.log(`[email not sent: DISABLE_EMAIL] to ${maskEmail(to)}: ${subject}`);
    return;
  }
  await transporter.sendMail({
    from: process.env.EMAIL_FROM || "MTG Artist Connection <noreply@mtgartistconnection.com>",
    to,
    subject,
    html,
    ...(unsubscribeUrl && {
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    }),
  });
  if (to.trim().toLowerCase() !== SITE_INBOX) {
    await recordActivity("email_sent");
  }
};

// Welcome email with retry
export const sendWelcomeEmail = async (to: string) => {
  const html = generateWelcomeEmail();
  const subject = "Welcome to MTG Artist Connection!";

  const maxRetries = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await sendEmail(to, subject, html);
      console.log(`Welcome email sent to ${maskEmail(to)}`);
      return;
    } catch (error) {
      lastError = error;
      console.error(`Failed to send welcome email to ${maskEmail(to)} (attempt ${attempt}/${maxRetries}):`, error);

      if (attempt < maxRetries) {
        const waitTime = Math.pow(2, attempt) * 1000;
        console.log(`Waiting ${waitTime}ms before retry...`);
        await new Promise((resolve) => setTimeout(resolve, waitTime));
      }
    }
  }

  console.error(`Failed to send welcome email to ${maskEmail(to)} after ${maxRetries} attempts`, lastError);
};
