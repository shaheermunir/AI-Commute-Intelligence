import { initializeApp, getApps, applicationDefault, getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const appConfig = {
  credential: applicationDefault(),
  projectId: firebaseConfig.projectId,
};

const app = getApps().length === 0 ? initializeApp(appConfig) : getApp();

export const adminDb = getFirestore(app, firebaseConfig.firestoreDatabaseId !== '(default)' ? firebaseConfig.firestoreDatabaseId : undefined);

