import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
// @ts-ignore getReactNativePersistence exists in RN bundle but not in TS types
import { initializeAuth, getAuth, getReactNativePersistence, Auth } from 'firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { getStorage, FirebaseStorage } from 'firebase/storage';
import { getFunctions, httpsCallable as sdkCallable, type Functions, type HttpsCallableOptions, type HttpsCallableResult } from 'firebase/functions';
import { withPlainErrors } from '../utils/callableErrors';
import {
  getFirestore,
  collection,
  doc,
  Firestore,
  CollectionReference,
  DocumentReference,
  Query,
  DocumentSnapshot,
  QuerySnapshot,
  serverTimestamp as firestoreServerTimestamp,
  arrayUnion as firestoreArrayUnion,
  arrayRemove as firestoreArrayRemove,
  increment as firestoreIncrement,
  collectionGroup,
} from 'firebase/firestore';

// Firebase configuration
const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY || '',
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || '',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || '',
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID || '',
};

// Initialize Firebase
let app: FirebaseApp;
let firebaseAuth: Auth;

if (getApps().length === 0) {
  app = initializeApp(firebaseConfig);
  // initializeAuth must be called right after initializeApp (only once).
  // getReactNativePersistence only exists in the RN entrypoint of
  // firebase/auth — on web (dev QA harness) fall back to default persistence.
  if (Platform.OS === 'web' || typeof getReactNativePersistence !== 'function') {
    firebaseAuth = getAuth(app);
  } else {
    firebaseAuth = initializeAuth(app, {
      persistence: getReactNativePersistence(AsyncStorage),
    });
  }
} else {
  app = getApp();
  firebaseAuth = getAuth(app);
}

// Export Firebase services
export { firebaseAuth };
export const db = getFirestore(app);
export const storage = getStorage(app);
export const functions = getFunctions(app);

// Collection references
export const collections = {
  users: collection(db, 'users'),
  leagues: collection(db, 'leagues'),
  drivers: collection(db, 'drivers'),
  constructors: collection(db, 'constructors'),
  fantasyTeams: collection(db, 'fantasyTeams'),
  races: collection(db, 'races'),
  transactions: collection(db, 'transactions'),
  seasons: collection(db, 'seasons'),
  notifications: collection(db, 'notifications'),
  errorLogs: collection(db, 'errorLogs'),
  articles: collection(db, 'articles'),
} as const;

// Helper to get subcollections
export const getLeagueMembers = (leagueId: string) =>
  collection(db, 'leagues', leagueId, 'members');

export const getLeagueInvites = (leagueId: string) =>
  collection(db, 'leagues', leagueId, 'invites');

export const getRaceResults = (raceId: string) =>
  collection(db, 'races', raceId, 'results');

export const getPriceHistory = (entityId: string) =>
  collection(db, 'priceHistory');

// Firestore helpers
export const serverTimestamp = firestoreServerTimestamp;
export const arrayUnion = firestoreArrayUnion;
export const arrayRemove = firestoreArrayRemove;
export const increment = firestoreIncrement;

// Helper to get collection group
export const getCollectionGroup = (collectionId: string) =>
  collectionGroup(db, collectionId);

// Type exports
export type { Auth, Firestore, FirebaseStorage, Functions, CollectionReference, DocumentReference, Query, DocumentSnapshot, QuerySnapshot };

/** Every server call goes through here, so an error message is the server's own sentence (F-218). */
export function httpsCallable<Req = unknown, Res = unknown>(fns: Functions, name: string, options?: HttpsCallableOptions): (data?: Req | null) => Promise<HttpsCallableResult<Res>> {
  return withPlainErrors(sdkCallable<Req, Res>(fns, name, options));
}

export { app, doc, collection };
