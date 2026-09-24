/**
 * /today → /home. Dashboard and Today merged into one Home (nav
 * simplification, Kapil Sep 24): two screens both answered "what's
 * happening now?". The route survives so old links land right.
 */
import { Redirect } from 'expo-router';
import React from 'react';

export default function TodayRedirect() {
  return <Redirect href="/home" />;
}
