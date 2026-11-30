import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { isAmazonBuild } from './storeDetection';
import { lineupClientTag } from './lineupWarmup';

/**
 * F-183: the version and platform a lineup save carries, for the server's log line. The version is
 * the one the update gate reads (AppUpdateGate); the Amazon build reports itself as `amazon`.
 */
export function saveClientTag(): { version: string; platform: string } {
  return lineupClientTag(Constants.expoConfig?.version, isAmazonBuild ? 'amazon' : Platform.OS);
}
