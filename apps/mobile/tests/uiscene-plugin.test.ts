// O17: the iOS 27 SDK refuses to launch apps without the UIScene life cycle. The config plugin that
// fixes Expo 57's template is proven against the REAL prebuild output (fixture captured from the Mac).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { patchAppDelegate } = require('../plugins/with-uiscene-lifecycle.js') as { patchAppDelegate: (s: string) => string };
const template = readFileSync(new URL('./fixtures/expo57-AppDelegate.swift', import.meta.url), 'utf8');

test('AppDelegate stops creating its own window and keeps launchOptions for the scene', () => {
  const out = patchAppDelegate(template);
  assert.doesNotMatch(out, /UIWindow\(frame: UIScreen\.main\.bounds\)/);
  assert.match(out, /var launchOptions: \[UIApplication\.LaunchOptionsKey: Any\]\?/);
  assert.match(out, /self\.launchOptions = launchOptions/);
  // React Native starts exactly once — from the SceneDelegate, in a window made from the scene
  assert.equal(out.match(/startReactNative\(/g)?.length, 1);
  assert.match(out, /class SceneDelegate: UIResponder, UIWindowSceneDelegate/);
  assert.match(out, /UIWindow\(windowScene: windowScene\)/);
  // deep links now arrive on the scene and are forwarded
  assert.match(out, /openURLContexts/);
  assert.match(out, /continue userActivity/);
});

test('idempotent, and loud when the template changes shape', () => {
  const once = patchAppDelegate(template);
  assert.equal(patchAppDelegate(once), once);
  assert.throws(() => patchAppDelegate('class AppDelegate {}'), /template changed/);
});
