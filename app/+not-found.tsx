import { Redirect } from 'expo-router';

/** A link to a screen that does not exist opens the app at its start, not at the router's own page (F-227). */
export default function NotFound() {
  return <Redirect href="/" />;
}
