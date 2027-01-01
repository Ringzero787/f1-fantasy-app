import * as admin from 'firebase-admin';

// Initialize Firebase Admin
admin.initializeApp();

// Export all functions
export * from './scoring/calculatePoints';
export * from './pricing/updatePrices';
export * from './locks/teamLocks';
export * from './locks/lineupUnlock';
export * from './admin/setAdminClaim';
export { aggregateAdminStats, getAdminStats } from './admin/adminStats';
export * from './news/fetchNews';
export * from './invites/sendInviteEmail';
export * from './purchases/validatePurchase';
export { applyLeagueExpansion } from './purchases/leagueExpansion';
export * from './notifications/triggers';
export * from './notifications/incompleteTeamAlerts';
export { savePushToken } from './notifications/pushToken';
export * from './avatars/generateAvatar';
export * from './users/deleteUserData';
export * from './notifications/sendBroadcast';
export * from './ingestion/checkResults';
export * from './ingestion/syncSchedule';
export * from './ingestion/scheduleMonitor';
export * from './cache/marketCache';
export * from './teams/teamOperations';
export { playerCall } from './playerCall';
export { checkTeamNameAvailable, renameTeam } from './teams/teamName';
export { setProfileName, onProfileNameWritten } from './users/profileNameFunctions';
// Undercut Moonshot (F-106): quote, confirm and cancel a call
export { moonshotQuote, moonshotConfirm, moonshotCancel, moonshotMenu, moonshotLeagueBoard } from './moonshot/calls';
export { onRaceCancelled } from './moonshot/settlement';
export { moonshotLiveSweep } from './moonshot/liveSweep';
export { onFantasyTeamDeleted } from './teams/teamSnapshotsCleanup';
// F-208: a deleted league takes its invites, chat and the rest of its subcollections with it
export { onLeagueDeleted } from './leagues/leagueCleanup';
// F-223: join a league by code, member row and team together
export { joinLeagueSecure } from './leagues/joinLeague';
// Undercut Pit Wall (F-075): deployed as the `pw` group, e.g. pw-createPortalHandoff
export * as pw from './pitwall';
// Charter (F-175): deployed as the `charter` group, e.g. charter-approveMember
export * as charter from './charter/functions';
export { onLeagueMemberWritten, onLeagueMemberCountChanged, reconcileAllLeagueMemberCounts } from './leagues/memberCount';
export * from './auth/signInWithAmazon';
export { appleAuthRedirect, claimAppleSignIn } from './auth/appleWebSignIn';
export { amazonAuthRedirect, claimAmazonSignIn } from './auth/amazonWebSignIn';
export { googleAuthRedirect, claimGoogleSignIn } from './auth/googleWebSignIn';
export { cleanupAuthHandoffs } from './auth/cleanup';
// F-162: the alarm that does not live on the build box
export { opsOffBoxAlarm } from './ops/offBoxAlarm';
