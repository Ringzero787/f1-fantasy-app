module.exports = {
  expo: {
    name: "Undercut",
    slug: "f1-fantasy-app",
    version: "2.13.0",
    orientation: "default",
    icon: "./assets/icon.png",
    scheme: "theundercut",
    userInterfaceStyle: "automatic",
    updates: {
      url: "https://u.expo.dev/e79dd8e5-5f63-40f9-a153-87c5225a2516"
    },
    // The runtime version says which native binary a JavaScript bundle may be loaded into. It was
    // the fixed string "1.0.0", set when OTA updates were first configured and never touched since,
    // so every build ever shipped — through four Expo SDKs — asked the update server for the same
    // runtime. The server still holds an update published on 2026-03-15 against it, and a 2.4.0
    // binary (SDK 55, RN 0.83) downloaded that March bundle and aborted half a second into its
    // second launch. That is what Apple rejected build 43 for.
    //
    // Tied to the app version, a build only accepts bundles published for its own version, and the
    // stale one can no longer match anything. Bump the version whenever the native layer changes —
    // which is the rule anyway — and an old bundle can never be loaded into a new binary again.
    runtimeVersion: { policy: "appVersion" },
    assetBundlePatterns: [
      "**/*"
    ],
    ios: {
      supportsTablet: true,
      bundleIdentifier: "com.undercut.app",
      buildNumber: "75",
      usesAppleSignIn: true,
      googleServicesFile: process.env.GOOGLE_SERVICES_IOS ?? "./GoogleService-Info.plist",
      infoPlist: {
        ITSAppUsesNonExemptEncryption: false,
      },
      // Universal Links: tapping https://undercut.humannpc.com/join?code=... opens the app
      // instead of Safari. The landing page in public/join.html stays as the fallback for
      // desktop and for anyone without the app installed.
      //
      // REQUIRES the Associated Domains capability on the com.undercut.app App ID and a
      // regenerated provisioning profile. Without it the next iOS archive FAILS TO SIGN —
      // see .aidlc/specs/F-113.md.
      associatedDomains: ["applinks:undercut.humannpc.com"],
    },
    android: {
      adaptiveIcon: {
        foregroundImage: "./assets/adaptive-icon.png",
        backgroundColor: "#0E0E0E"
      },
      package: "com.undercut.app",
      // 65 went to Play internal testing as 2.4.0 (OP-098), which is why 2.4.1 starts at 66: Play
      // refuses a version code it has already seen, released or not.
      // 86-90 (and iOS builds 70-74) were spent on 2.12.0 test builds, so 2.13.0 starts at 91 (iOS 75).
      versionCode: 93,
      googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json",
      blockedPermissions: [
        "android.permission.CAMERA",
        "android.permission.RECORD_AUDIO",
      ],
      // App Links: the same https invite opens the app rather than Chrome. `autoVerify`
      // makes Android fetch /.well-known/assetlinks.json on install and only honour the
      // link if a fingerprint there matches the one the APK was signed with.
      //
      // Play re-signs every upload with ITS OWN key, so that file must list the Play App
      // signing certificate, not only our upload key — otherwise verification silently
      // fails for everyone who installed from Play. See .aidlc/specs/F-113.md.
      intentFilters: [
        {
          action: "VIEW",
          autoVerify: true,
          // Exact paths, not a prefix: pathPrefix "/join" would also claim /join-pro,
          // /joinleague and anything else starting with those five characters. The app only
          // understands these two (extractInviteCode in app/_layout.tsx), and the invite email
          // sends /join?code=… — a query string does not affect path matching.
          data: [
            { scheme: "https", host: "undercut.humannpc.com", path: "/join" },
            { scheme: "https", host: "undercut.humannpc.com", path: "/join.html" },
          ],
          category: ["BROWSABLE", "DEFAULT"],
        },
      ]
    },
    web: {
      bundler: "metro",
      output: "single",
      favicon: "./assets/favicon.png"
    },
    plugins: [
      // Re-injects the Undercut release signing config that `expo prebuild
      // --clean` wipes from android/app/build.gradle (F-048). Password from
      // UC_KEYSTORE_PASSWORD or the untracked .signing.env, read only at prebuild.
      "./plugins/withReleaseSigning",
      // Raises every pod to the app's iOS minimum: Xcode 27 refuses the iOS 12 pods (2.9.0 build).
      "./plugins/withPodDeploymentTarget",
      "expo-sharing",
      ["expo-build-properties", {
        ios: {
          useFrameworks: "static",
        },
        android: {
          targetSdkVersion: 36,
          // SDK 58's own modules refuse to be compiled against anything older (checkAarMetadata).
          // Needs platforms;android-37.0 and build-tools;37.0.0 on the build box.
          compileSdkVersion: 37,
          buildToolsVersion: "37.0.0",
          ndkVersion: "27.1.12297006",
          useLegacyPackaging: false,
          edgeToEdgeEnabled: true,
          // R8: shrink and obfuscate the release build (Play Console's "R8 optimization" advice).
          // Expo modules and Reanimated ship their own keep rules; these cover the rest of the
          // native surface, whose classes are reached by name at runtime.
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          extraProguardRules: [
            "-keep class com.facebook.hermes.** { *; }",
            "-keep class com.facebook.jni.** { *; }",
            "-keep class com.facebook.react.** { *; }",
            "-keep class com.swmansion.** { *; }",
            "-keep class com.horcrux.svg.** { *; }",
            "-keep class com.reactnativegooglesignin.** { *; }",
            "-keep class com.google.android.gms.auth.** { *; }",
            "-keep class expo.modules.** { *; }",
            "-keep class com.undercut.app.** { *; }",
            "-dontwarn com.google.android.gms.**",
            "-dontwarn okhttp3.**",
            "-dontwarn okio.**",
            // Amazon's in-app purchasing SDK resolves its own components by reflection — its "Kiwi"
            // framework registers classes by name and injects them into an activity lifecycle
            // callback. R8 renamed them, the lookup returned null, and the Amazon build of 2.4.0
            // force-closed on launch before a line of JavaScript ran. Amazon rejected it for that.
            // The purchase library bundles the SDK but its own keep rules cover only its own
            // package, so these have to live here.
            //
            // Only on the Amazon build. `expo-iap` links the Amazon flavour only when fireOS is on
            // (below), so the Play AAB has no com.amazon classes to keep — and keeping the
            // attributes app-wide would hand every Play build the generic signatures and
            // inner-class names that the shipped 2.4.0 did without. `build-uc-apk-amazon.sh`
            // asserts these lines reach android/app/proguard-rules.pro, because the failure mode
            // of getting this switch wrong is the force-close Amazon already rejected once.
            ...(process.env.EXPO_PUBLIC_STORE === 'amazon' ? [
              "-keep class com.amazon.** { *; }",
              "-keep class dev.hyo.openiap.** { *; }",
              "-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod",
              "-dontwarn com.amazon.**",
            ] : []),
          ].join("\n"),
        },
      }],
      // SDK 56+ ignores the top-level `splash` block: without this plugin the native splash is a blank
      // white screen. The values reproduce what SDK 55 generated. The launch reveal starts from the
      // splash's U at 30% of the screen's short side (SPLASH_U_FRACTION), so on iOS the square image
      // has to span the screen instead of sitting at a fixed width.
      ["expo-splash-screen", {
        image: "./assets/splash.png",
        resizeMode: "contain",
        backgroundColor: "#0E0E0E",
        imageWidth: 200,
        ios: { enableFullScreenImage_legacy: true },
      }],
      "expo-router",
      "expo-asset",
      ["expo-font", {
        // Embed the Grid faces natively (family name = file name) so
        // release builds don't depend on expo-font's runtime asset loading,
        // which fails in release ("Unable to download asset from url:").
        fonts: [
          "./assets/fonts/ArchivoExpanded_400Regular.ttf",
          "./assets/fonts/ArchivoExpanded_700Bold.ttf",
          "./assets/fonts/ArchivoExpanded_900Black.ttf",
          "./node_modules/@expo-google-fonts/jetbrains-mono/500Medium/JetBrainsMono_500Medium.ttf",
          "./node_modules/@expo-google-fonts/jetbrains-mono/700Bold/JetBrainsMono_700Bold.ttf",
          // the Continue with Google label only: the face Google's sign-in button guidelines name
          "./assets/fonts/GoogleSans_500Medium.ttf",
        ],
      }],
      "expo-web-browser",
      "expo-image",
      [
        "expo-image-picker",
        {
          photosPermission: "Allow $(PRODUCT_NAME) to access your photos to set your profile picture."
        }
      ],
      ...(process.env.EXPO_PUBLIC_STORE === 'amazon' ? [] : ["@react-native-google-signin/google-signin"]),
      // In-app purchase. The Amazon build must use the Amazon flavour of the billing library, which
      // is a different native dependency and a different gradle flavour, so the same switch that
      // drops Google Sign-In selects it. The build scripts assert the result either way, because
      // getting this wrong produces a build that looks fine and cannot sell anything.
      ["expo-iap", { modules: { amazon: { fireOS: process.env.EXPO_PUBLIC_STORE === 'amazon' } } }],
      "expo-apple-authentication",
      "expo-notifications",
      "expo-secure-store",
    ],
    experiments: {
      typedRoutes: true
    },
    privacyPolicyUrl: "https://undercut.humannpc.com/privacy",
    extra: {
      router: {
        origin: false
      },
      eas: {
        projectId: "e79dd8e5-5f63-40f9-a153-87c5225a2516"
      }
    }
  }
};
