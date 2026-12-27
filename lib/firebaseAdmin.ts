/**
 * lib/firebaseAdmin.ts
 *
 * Server-only Firebase Admin SDK singleton.
 * Reads credentials strictly from environment variables (never hardcoded):
 * - `FIREBASE_SERVICE_ACCOUNT_KEY` (full JSON string), OR
 * - `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`
 */

import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from "firebase-admin/app";
import { getAuth, type Auth, type DecodedIdToken } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

const ADMIN_APP_NAME = "skyfox-pos-admin";

function loadServiceAccountFromEnv(): ServiceAccount | null {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      const projectId = String(parsed.project_id || parsed.projectId || "").trim();
      const clientEmail = String(parsed.client_email || parsed.clientEmail || "").trim();
      const privateKey = String(parsed.private_key || parsed.privateKey || "")
        .replace(/\\n/g, "\n")
        .trim();
      if (projectId && clientEmail && privateKey) {
        return { projectId, clientEmail, privateKey };
      }
    } catch (err) {
      console.error("[FirebaseAdmin] Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY JSON:", err);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();

  if (projectId && clientEmail && privateKey) {
    return { projectId, clientEmail, privateKey };
  }

  return null;
}

export function isFirebaseAdminConfigured(): boolean {
  return loadServiceAccountFromEnv() !== null;
}

export function getAdminApp(): App | null {
  const existing = getApps().find((a) => a.name === ADMIN_APP_NAME);
  if (existing) return existing;

  const serviceAccount = loadServiceAccountFromEnv();
  if (!serviceAccount) return null;

  try {
    return initializeApp(
      {
        credential: cert(serviceAccount),
        projectId: serviceAccount.projectId,
      },
      ADMIN_APP_NAME
    );
  } catch {
    try {
      return getApp(ADMIN_APP_NAME);
    } catch {
      return null;
    }
  }
}

export function getAdminAuth(): Auth | null {
  const app = getAdminApp();
  return app ? getAuth(app) : null;
}

export function getAdminDb(): Firestore | null {
  const app = getAdminApp();
  return app ? getFirestore(app) : null;
}

export async function verifyFirebaseBearerToken(
  authorizationHeader: string | null
): Promise<{
  present: boolean;
  decoded: DecodedIdToken | null;
  error?: string;
}> {
  if (!authorizationHeader) {
    return { present: false, decoded: null };
  }
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]?.trim()) {
    return { present: true, decoded: null, error: "Malformed Authorization Bearer header." };
  }

  const adminAuth = getAdminAuth();
  if (!adminAuth) {
    return {
      present: true,
      decoded: null,
      error: "Firebase Admin SDK credentials are not configured on the server.",
    };
  }

  try {
    const decoded = await adminAuth.verifyIdToken(match[1].trim(), true);
    return { present: true, decoded };
  } catch {
    return { present: true, decoded: null, error: "Invalid or expired Firebase ID token." };
  }
}
