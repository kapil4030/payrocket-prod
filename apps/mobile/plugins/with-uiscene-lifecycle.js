// O17: the iOS 27 SDK refuses to launch an app that hasn't adopted the UIScene life cycle
// ("Application failed to launch: UIScene life cycle is required for apps built with this SDK").
// Expo SDK 57's prebuild template still starts React Native from the AppDelegate, so the first
// Xcode 27 build of Payrocket launched straight back to the home screen. This config plugin
// makes every `expo prebuild` (local and EAS) produce a scene-based app:
//   1. Info.plist gains UIApplicationSceneManifest → SceneDelegate (single scene).
//   2. AppDelegate stops creating the window; it keeps launchOptions for the scene.
//   3. A SceneDelegate creates the window FROM the UIWindowScene, starts React Native in it, and
//      forwards deep links (fieldos://, universal links) that now arrive on the scene, not the app.
// Idempotent; fails the prebuild loudly if the template changed shape (never ships a half-patch).
// Remove once Expo's template adopts scenes (tracked in expo/expo#46664).
const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

const MARKER = '// payrocket:uiscene-lifecycle';

const SCENE_DELEGATE = `

${MARKER}
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let factory = appDelegate.reactNativeFactory else { return }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.window = window
    factory.startReactNative(withModuleName: "main", in: window, launchOptions: appDelegate.launchOptions)
    for context in connectionOptions.urlContexts {
      _ = RCTLinkingManager.application(UIApplication.shared, open: context.url, options: [:])
    }
    for activity in connectionOptions.userActivities {
      _ = RCTLinkingManager.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      _ = RCTLinkingManager.application(UIApplication.shared, open: context.url, options: [:])
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = RCTLinkingManager.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }
}
`;

function patchAppDelegate(src) {
  if (src.includes(MARKER)) return src;
  let out = src;
  const factoryProp = /(var reactNativeFactory: RCTReactNativeFactory\?\n)/;
  if (!factoryProp.test(out)) throw new Error('with-uiscene-lifecycle: AppDelegate has no reactNativeFactory property — template changed');
  out = out.replace(factoryProp, '$1  var launchOptions: [UIApplication.LaunchOptionsKey: Any]?\n');
  const start = /#if os\(iOS\) \|\| os\(tvOS\)\s*\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\s*\n\s*factory\.startReactNative\([\s\S]*?launchOptions: launchOptions\)\s*\n#endif/;
  if (!start.test(out)) throw new Error('with-uiscene-lifecycle: AppDelegate window/startReactNative block not found — template changed');
  out = out.replace(start, '    // The window now comes from the scene (SceneDelegate, below).\n    self.launchOptions = launchOptions');
  return out + SCENE_DELEGATE;
}

module.exports = function withUISceneLifecycle(config) {
  config = withInfoPlist(config, (c) => {
    c.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          { UISceneConfigurationName: 'Default Configuration', UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate' },
        ],
      },
    };
    return c;
  });
  config = withAppDelegate(config, (c) => {
    if (c.modResults.language !== 'swift') throw new Error('with-uiscene-lifecycle: expected a Swift AppDelegate');
    c.modResults.contents = patchAppDelegate(c.modResults.contents);
    return c;
  });
  return config;
};
module.exports.patchAppDelegate = patchAppDelegate;
