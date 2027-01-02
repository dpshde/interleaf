#!/usr/bin/env python3
"""
Generates a clean, deterministic native Xcode project at ios-raw/InterleafRaw.xcodeproj
for Interleaf RAW (simple .leaf Reader + RAW Split View with API-key sync & iPhone Duo support).
Reuses ios/Frameworks/InterleafCore.xcframework, bundled OFL fonts, and cli/internal/bible/bsb.dat.gz.
"""
import hashlib
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IOS_RAW_DIR = os.path.join(ROOT, "ios-raw")
PROJ_DIR = os.path.join(IOS_RAW_DIR, "InterleafRaw.xcodeproj")
PBXPROJ = os.path.join(PROJ_DIR, "project.pbxproj")


def read_marketing_version() -> str:
    pkg_path = os.path.join(ROOT, "package.json")
    with open(pkg_path, "r", encoding="utf-8") as f:
        return str(json.load(f).get("version", "0.1.0")).strip()


MARKETING_VERSION = read_marketing_version()


def uid(seed: str) -> str:
    return hashlib.sha1(f"interleaf-ios-raw:{seed}".encode()).hexdigest()[:24].upper()


APP_SOURCES = [
    ("InterleafRaw/InterleafRawApp.swift", "InterleafRawApp.swift"),
    ("InterleafRaw/Theme/RawTheme.swift", "RawTheme.swift"),
    ("InterleafRaw/Core/RawFFI.swift", "RawFFI.swift"),
    ("InterleafRaw/Core/OfflineBSB.swift", "OfflineBSB.swift"),
    ("InterleafRaw/Core/LeafAPIClient.swift", "LeafAPIClient.swift"),
    ("InterleafRaw/Core/LeafLibrary.swift", "LeafLibrary.swift"),
    ("InterleafRaw/Core/DuoSplitLayout.swift", "DuoSplitLayout.swift"),
    ("InterleafRaw/Core/RawStore.swift", "RawStore.swift"),
    ("InterleafRaw/Views/RawEditorView.swift", "RawEditorView.swift"),
    ("InterleafRaw/Views/SimpleReaderView.swift", "SimpleReaderView.swift"),
    ("InterleafRaw/Views/BookChapterPickerSheet.swift", "BookChapterPickerSheet.swift"),
    ("InterleafRaw/Views/APIKeySheet.swift", "APIKeySheet.swift"),
    ("InterleafRaw/Views/LeavesSheet.swift", "LeavesSheet.swift"),
    ("InterleafRaw/Views/GitHubHistorySheet.swift", "GitHubHistorySheet.swift"),
    ("InterleafRaw/Views/RawRootView.swift", "RawRootView.swift"),
]

TEST_SOURCES = [
    ("InterleafRawTests/InterleafRawTests.swift", "InterleafRawTests.swift"),
]

FONT_DIR = os.path.join(ROOT, "ios/Interleaf/Resources/Fonts")
FONT_FILES = sorted(f for f in os.listdir(FONT_DIR) if f.endswith(".ttf"))

DATA_RESOURCES = [
    ("../cli/internal/bible/bsb.dat.gz", "bsb.dat.gz", "file"),
]


def build_pbxproj() -> str:
    file_refs = []
    build_files = []
    app_source_build_ids = []
    test_source_build_ids = []
    resource_build_ids = []

    for rel, name in APP_SOURCES:
        fref = uid(f"fref:{rel}")
        bf = uid(f"bf:{rel}")
        file_refs.append(
            f'\t\t{fref} /* {name} */ = {{isa = PBXFileReference; lastKnownFileType = sourcecode.swift; name = "{name}"; path = "{rel}"; sourceTree = "<group>"; }};'
        )
        build_files.append(f'\t\t{bf} /* {name} in Sources */ = {{isa = PBXBuildFile; fileRef = {fref} /* {name} */; }};')
        app_source_build_ids.append((bf, name))

    for rel, name in TEST_SOURCES:
        fref = uid(f"fref:{rel}")
        bf = uid(f"bf:{rel}")
        file_refs.append(
            f'\t\t{fref} /* {name} */ = {{isa = PBXFileReference; lastKnownFileType = sourcecode.swift; name = "{name}"; path = "{rel}"; sourceTree = "<group>"; }};'
        )
        build_files.append(f'\t\t{bf} /* {name} in Sources */ = {{isa = PBXBuildFile; fileRef = {fref} /* {name} */; }};')
        test_source_build_ids.append((bf, name))

    assets_fref = uid("fref:Assets.xcassets")
    assets_bf = uid("bf:Assets.xcassets")
    file_refs.append(
        f'\t\t{assets_fref} /* Assets.xcassets */ = {{isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; name = Assets.xcassets; path = InterleafRaw/Resources/Assets.xcassets; sourceTree = "<group>"; }};'
    )
    build_files.append(f'\t\t{assets_bf} /* Assets.xcassets in Resources */ = {{isa = PBXBuildFile; fileRef = {assets_fref} /* Assets.xcassets */; }};')
    resource_build_ids.append((assets_bf, "Assets.xcassets"))

    info_fref = uid("fref:Info.plist")
    file_refs.append(
        f'\t\t{info_fref} /* Info.plist */ = {{isa = PBXFileReference; lastKnownFileType = text.plist.xml; name = Info.plist; path = InterleafRaw/Info.plist; sourceTree = "<group>"; }};'
    )

    font_frefs = []
    for fname in FONT_FILES:
        rel = f"../ios/Interleaf/Resources/Fonts/{fname}"
        fref = uid(f"fref:{rel}")
        bf = uid(f"bf:{rel}")
        file_refs.append(
            f'\t\t{fref} /* {fname} */ = {{isa = PBXFileReference; lastKnownFileType = file; name = "{fname}"; path = "{rel}"; sourceTree = "<group>"; }};'
        )
        build_files.append(f'\t\t{bf} /* {fname} in Resources */ = {{isa = PBXBuildFile; fileRef = {fref} /* {fname} */; }};')
        resource_build_ids.append((bf, fname))
        font_frefs.append((fref, fname))

    data_frefs = []
    for rel, name, ftype in DATA_RESOURCES:
        fref = uid(f"fref:{rel}")
        bf = uid(f"bf:{rel}")
        file_refs.append(
            f'\t\t{fref} /* {name} */ = {{isa = PBXFileReference; lastKnownFileType = {ftype}; name = "{name}"; path = "{rel}"; sourceTree = "<group>"; }};'
        )
        build_files.append(f'\t\t{bf} /* {name} in Resources */ = {{isa = PBXBuildFile; fileRef = {fref} /* {name} */; }};')
        resource_build_ids.append((bf, name))
        data_frefs.append((fref, name))

    xcf_fref = uid("fref:InterleafCore.xcframework")
    xcf_bf = uid("bf:InterleafCore.xcframework")
    file_refs.append(
        f'\t\t{xcf_fref} /* InterleafCore.xcframework */ = {{isa = PBXFileReference; lastKnownFileType = wrapper.xcframework; name = InterleafCore.xcframework; path = ../ios/Frameworks/InterleafCore.xcframework; sourceTree = "<group>"; }};'
    )
    build_files.append(f'\t\t{xcf_bf} /* InterleafCore.xcframework in Frameworks */ = {{isa = PBXBuildFile; fileRef = {xcf_fref} /* InterleafCore.xcframework */; }};')

    app_prod = uid("prod:InterleafRaw.app")
    test_prod = uid("prod:InterleafRawTests.xctest")
    file_refs.append(
        f'\t\t{app_prod} /* InterleafRaw.app */ = {{isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = InterleafRaw.app; sourceTree = BUILT_PRODUCTS_DIR; }};'
    )
    file_refs.append(
        f'\t\t{test_prod} /* InterleafRawTests.xctest */ = {{isa = PBXFileReference; explicitFileType = wrapper.cfbundle; includeInIndex = 0; path = InterleafRawTests.xctest; sourceTree = BUILT_PRODUCTS_DIR; }};'
    )

    root_group = uid("group:root")
    app_group = uid("group:InterleafRaw")
    fonts_group = uid("group:Fonts")
    data_group = uid("group:Data")
    tests_group = uid("group:InterleafRawTests")
    frameworks_group = uid("group:Frameworks")
    products_group = uid("group:Products")

    project_id = uid("project:InterleafRaw")
    app_target = uid("target:InterleafRaw")
    test_target = uid("target:InterleafRawTests")
    app_sources_phase = uid("phase:app:sources")
    app_frameworks_phase = uid("phase:app:frameworks")
    app_resources_phase = uid("phase:app:resources")
    test_sources_phase = uid("phase:test:sources")
    test_frameworks_phase = uid("phase:test:frameworks")
    test_dep = uid("dep:test->app")
    test_proxy = uid("proxy:app")

    proj_cfg_list = uid("cfglist:project")
    proj_dbg = uid("cfg:project:Debug")
    proj_rel = uid("cfg:project:Release")
    app_cfg_list = uid("cfglist:app")
    app_dbg = uid("cfg:app:Debug")
    app_rel = uid("cfg:app:Release")
    test_cfg_list = uid("cfglist:test")
    test_dbg = uid("cfg:test:Debug")
    test_rel = uid("cfg:test:Release")

    def fmt_list(pairs):
        return "\n".join(f"\t\t\t\t{i} /* {n} */," for i, n in pairs)

    app_group_children = [(uid(f"fref:{rel}"), name) for rel, name in APP_SOURCES] + [
        (assets_fref, "Assets.xcassets"),
        (info_fref, "Info.plist"),
        (fonts_group, "Fonts"),
        (data_group, "Data"),
    ]
    test_group_children = [(uid(f"fref:{rel}"), name) for rel, name in TEST_SOURCES]

    return f"""// !$*UTF8*$!
{{
	archiveVersion = 1;
	classes = {{
	}};
	objectVersion = 56;
	objects = {{

/* Begin PBXBuildFile section */
{chr(10).join(build_files)}
/* End PBXBuildFile section */

/* Begin PBXContainerItemProxy section */
		{test_proxy} /* PBXContainerItemProxy */ = {{
			isa = PBXContainerItemProxy;
			containerPortal = {project_id} /* Project object */;
			proxyType = 1;
			remoteGlobalIDString = {app_target};
			remoteInfo = InterleafRaw;
		}};
/* End PBXContainerItemProxy section */

/* Begin PBXFileReference section */
{chr(10).join(file_refs)}
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		{app_frameworks_phase} /* Frameworks */ = {{
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
				{xcf_bf} /* InterleafCore.xcframework in Frameworks */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		}};
		{test_frameworks_phase} /* Frameworks */ = {{
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		}};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		{root_group} = {{
			isa = PBXGroup;
			children = (
				{app_group} /* InterleafRaw */,
				{tests_group} /* InterleafRawTests */,
				{frameworks_group} /* Frameworks */,
				{products_group} /* Products */,
			);
			sourceTree = "<group>";
		}};
		{app_group} /* InterleafRaw */ = {{
			isa = PBXGroup;
			children = (
{fmt_list(app_group_children)}
			);
			name = InterleafRaw;
			sourceTree = "<group>";
		}};
		{fonts_group} /* Fonts */ = {{
			isa = PBXGroup;
			children = (
{fmt_list(font_frefs)}
			);
			name = Fonts;
			sourceTree = "<group>";
		}};
		{data_group} /* Data */ = {{
			isa = PBXGroup;
			children = (
{fmt_list(data_frefs)}
			);
			name = Data;
			sourceTree = "<group>";
		}};
		{tests_group} /* InterleafRawTests */ = {{
			isa = PBXGroup;
			children = (
{fmt_list(test_group_children)}
			);
			name = InterleafRawTests;
			sourceTree = "<group>";
		}};
		{frameworks_group} /* Frameworks */ = {{
			isa = PBXGroup;
			children = (
				{xcf_fref} /* InterleafCore.xcframework */,
			);
			name = Frameworks;
			sourceTree = "<group>";
		}};
		{products_group} /* Products */ = {{
			isa = PBXGroup;
			children = (
				{app_prod} /* InterleafRaw.app */,
				{test_prod} /* InterleafRawTests.xctest */,
			);
			name = Products;
			sourceTree = "<group>";
		}};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		{app_target} /* InterleafRaw */ = {{
			isa = PBXNativeTarget;
			buildConfigurationList = {app_cfg_list} /* Build configuration list for PBXNativeTarget "InterleafRaw" */;
			buildPhases = (
				{app_sources_phase} /* Sources */,
				{app_frameworks_phase} /* Frameworks */,
				{app_resources_phase} /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = InterleafRaw;
			productName = InterleafRaw;
			productReference = {app_prod} /* InterleafRaw.app */;
			productType = "com.apple.product-type.application";
		}};
		{test_target} /* InterleafRawTests */ = {{
			isa = PBXNativeTarget;
			buildConfigurationList = {test_cfg_list} /* Build configuration list for PBXNativeTarget "InterleafRawTests" */;
			buildPhases = (
				{test_sources_phase} /* Sources */,
				{test_frameworks_phase} /* Frameworks */,
			);
			buildRules = (
			);
			dependencies = (
				{test_dep} /* PBXTargetDependency */,
			);
			name = InterleafRawTests;
			productName = InterleafRawTests;
			productReference = {test_prod} /* InterleafRawTests.xctest */;
			productType = "com.apple.product-type.bundle.unit-test";
		}};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		{project_id} /* Project object */ = {{
			isa = PBXProject;
			attributes = {{
				BuildIndependentTargetsInParallel = 1;
				LastSwiftUpdateCheck = 2600;
				LastUpgradeCheck = 2600;
				TargetAttributes = {{
					{app_target} = {{
						CreatedOnToolsVersion = 26.0;
					}};
					{test_target} = {{
						CreatedOnToolsVersion = 26.0;
						TestTargetID = {app_target};
					}};
				}};
			}};
			buildConfigurationList = {proj_cfg_list} /* Build configuration list for PBXProject "InterleafRaw" */;
			compatibilityVersion = "Xcode 14.0";
			developmentRegion = en;
			hasScannedForEncodings = 0;
			knownRegions = (
				en,
				Base,
			);
			mainGroup = {root_group};
			productRefGroup = {products_group} /* Products */;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				{app_target} /* InterleafRaw */,
				{test_target} /* InterleafRawTests */,
			);
		}};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		{app_resources_phase} /* Resources */ = {{
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
{fmt_list(resource_build_ids)}
			);
			runOnlyForDeploymentPostprocessing = 0;
		}};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		{app_sources_phase} /* Sources */ = {{
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
{fmt_list(app_source_build_ids)}
			);
			runOnlyForDeploymentPostprocessing = 0;
		}};
		{test_sources_phase} /* Sources */ = {{
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
{fmt_list(test_source_build_ids)}
			);
			runOnlyForDeploymentPostprocessing = 0;
		}};
/* End PBXSourcesBuildPhase section */

/* Begin PBXTargetDependency section */
		{test_dep} /* PBXTargetDependency */ = {{
			isa = PBXTargetDependency;
			target = {app_target} /* InterleafRaw */;
			targetProxy = {test_proxy} /* PBXContainerItemProxy */;
		}};
/* End PBXTargetDependency section */

/* Begin XCBuildConfiguration section */
		{proj_dbg} /* Debug */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ALWAYS_SEARCH_USER_PATHS = NO;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				COPY_PHASE_STRIP = NO;
				DEBUG_INFORMATION_FORMAT = dwarf;
				ENABLE_STRICT_OBJC_MSGSEND = YES;
				ENABLE_TESTABILITY = YES;
				GCC_OPTIMIZATION_LEVEL = 0;
				IPHONEOS_DEPLOYMENT_TARGET = 26.0;
				MTL_ENABLE_DEBUG_INFO = INCLUDE_SOURCE;
				ONLY_ACTIVE_ARCH = YES;
				OTHER_LDFLAGS = (
					"$(inherited)",
					"-lz",
				);
				SDKROOT = iphoneos;
				SWIFT_ACTIVE_COMPILATION_CONDITIONS = DEBUG;
				SWIFT_OPTIMIZATION_LEVEL = "-Onone";
				SWIFT_VERSION = 6.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			}};
			name = Debug;
		}};
		{proj_rel} /* Release */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ALWAYS_SEARCH_USER_PATHS = NO;
				ASSETCATALOG_COMPILER_OPTIMIZATION = space;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				COPY_PHASE_STRIP = YES;
				DEAD_CODE_STRIPPING = YES;
				DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";
				DEPLOYMENT_POSTPROCESSING = YES;
				ENABLE_NS_ASSERTIONS = NO;
				ENABLE_STRICT_OBJC_MSGSEND = YES;
				GCC_OPTIMIZATION_LEVEL = z;
				GCC_SYMBOLS_PRIVATE_EXTERN = YES;
				IPHONEOS_DEPLOYMENT_TARGET = 26.0;
				LD_EXPORT_SYMBOLS = NO;
				LLVM_LTO = YES;
				OTHER_LDFLAGS = (
					"$(inherited)",
					"-lz",
					"-Wl,-dead_strip",
					"-Wl,-dead_strip_dylibs",
					"-Wl,-x",
				);
				OTHER_SWIFT_FLAGS = (
					"$(inherited)",
					"-num-threads",
					"1",
					"-Xfrontend",
					"-internalize-at-link",
					"-Xllvm",
					"-enable-machine-outliner=always",
				);
				SDKROOT = iphoneos;
				STRIP_INSTALLED_PRODUCT = YES;
				STRIP_STYLE = all;
				STRIP_SWIFT_SYMBOLS = YES;
				SWIFT_COMPILATION_MODE = wholemodule;
				SWIFT_OPTIMIZATION_LEVEL = "-Osize";
				SWIFT_VERSION = 6.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			}};
			name = Release;
		}};
		{app_dbg} /* Debug */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ASSETCATALOG_COMPILER_ACCENT_COLOR_NAME = AccentColor;
				ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = "";
				FRAMEWORK_SEARCH_PATHS = (
					"$(inherited)",
					"$(PROJECT_DIR)/../ios/Frameworks",
				);
				GENERATE_INFOPLIST_FILE = NO;
				INFOPLIST_FILE = InterleafRaw/Info.plist;
				LD_RUNPATH_SEARCH_PATHS = (
					"$(inherited)",
					"@executable_path/Frameworks",
				);
				MARKETING_VERSION = {MARKETING_VERSION};
				PRODUCT_BUNDLE_IDENTIFIER = bible.interleaf.raw;
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_EMIT_LOC_STRINGS = YES;
			}};
			name = Debug;
		}};
		{app_rel} /* Release */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				ASSETCATALOG_COMPILER_ACCENT_COLOR_NAME = AccentColor;
				ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = "";
				FRAMEWORK_SEARCH_PATHS = (
					"$(inherited)",
					"$(PROJECT_DIR)/../ios/Frameworks",
				);
				GENERATE_INFOPLIST_FILE = NO;
				INFOPLIST_FILE = InterleafRaw/Info.plist;
				LD_RUNPATH_SEARCH_PATHS = (
					"$(inherited)",
					"@executable_path/Frameworks",
				);
				MARKETING_VERSION = {MARKETING_VERSION};
				PRODUCT_BUNDLE_IDENTIFIER = bible.interleaf.raw;
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_EMIT_LOC_STRINGS = NO;
			}};
			name = Release;
		}};
		{test_dbg} /* Debug */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				BUNDLE_LOADER = "$(TEST_HOST)";
				CODE_SIGN_STYLE = Automatic;
				GENERATE_INFOPLIST_FILE = YES;
				PRODUCT_BUNDLE_IDENTIFIER = bible.interleaf.raw.tests;
				PRODUCT_NAME = "$(TARGET_NAME)";
				TEST_HOST = "$(BUILT_PRODUCTS_DIR)/InterleafRaw.app/$(BUNDLE_EXECUTABLE_FOLDER_PATH)/InterleafRaw";
			}};
			name = Debug;
		}};
		{test_rel} /* Release */ = {{
			isa = XCBuildConfiguration;
			buildSettings = {{
				BUNDLE_LOADER = "$(TEST_HOST)";
				CODE_SIGN_STYLE = Automatic;
				GENERATE_INFOPLIST_FILE = YES;
				PRODUCT_BUNDLE_IDENTIFIER = bible.interleaf.raw.tests;
				PRODUCT_NAME = "$(TARGET_NAME)";
				TEST_HOST = "$(BUILT_PRODUCTS_DIR)/InterleafRaw.app/$(BUNDLE_EXECUTABLE_FOLDER_PATH)/InterleafRaw";
			}};
			name = Release;
		}};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		{proj_cfg_list} /* Build configuration list for PBXProject "InterleafRaw" */ = {{
			isa = XCConfigurationList;
			buildConfigurations = (
				{proj_dbg} /* Debug */,
				{proj_rel} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		}};
		{app_cfg_list} /* Build configuration list for PBXNativeTarget "InterleafRaw" */ = {{
			isa = XCConfigurationList;
			buildConfigurations = (
				{app_dbg} /* Debug */,
				{app_rel} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		}};
		{test_cfg_list} /* Build configuration list for PBXNativeTarget "InterleafRawTests" */ = {{
			isa = XCConfigurationList;
			buildConfigurations = (
				{test_dbg} /* Debug */,
				{test_rel} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		}};
/* End XCConfigurationList section */
	}};
	rootObject = {project_id} /* Project object */;
}}
"""


def write_scheme():
    scheme_dir = os.path.join(PROJ_DIR, "xcshareddata/xcschemes")
    os.makedirs(scheme_dir, exist_ok=True)
    app_target = uid("target:InterleafRaw")
    test_target = uid("target:InterleafRawTests")
    scheme = f"""<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion = "2600" version = "1.7">
   <BuildAction parallelizeBuildables = "YES" buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry buildForTesting = "YES" buildForRunning = "YES" buildForProfiling = "YES" buildForArchiving = "YES" buildForAnalyzing = "YES">
            <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{app_target}" BuildableName = "InterleafRaw.app" BlueprintName = "InterleafRaw" ReferencedContainer = "container:InterleafRaw.xcodeproj"></BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference skipped = "NO">
            <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{test_target}" BuildableName = "InterleafRawTests.xctest" BlueprintName = "InterleafRawTests" ReferencedContainer = "container:InterleafRaw.xcodeproj"></BuildableReference>
         </TestableReference>
      </Testables>
   </TestAction>
   <LaunchAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" launchStyle = "0" useCustomWorkingDirectory = "NO" ignoresPersistentStateOnLaunch = "NO" debugDocumentVersioning = "YES" debugServiceExtension = "internal" allowLocationSimulation = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{app_target}" BuildableName = "InterleafRaw.app" BlueprintName = "InterleafRaw" ReferencedContainer = "container:InterleafRaw.xcodeproj"></BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction buildConfiguration = "Release" shouldUseLaunchSchemeArgsEnv = "YES" savedToolIdentifier = "" useCustomWorkingDirectory = "NO" debugDocumentVersioning = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{app_target}" BuildableName = "InterleafRaw.app" BlueprintName = "InterleafRaw" ReferencedContainer = "container:InterleafRaw.xcodeproj"></BuildableReference>
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction buildConfiguration = "Debug"></AnalyzeAction>
   <ArchiveAction buildConfiguration = "Release" revealArchiveInOrganizer = "YES"></ArchiveAction>
</Scheme>
"""
    write_if_changed(os.path.join(scheme_dir, "InterleafRaw.xcscheme"), scheme)


def write_if_changed(path, content):
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            if f.read() == content:
                return False
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    return True


def main():
    os.makedirs(PROJ_DIR, exist_ok=True)
    changed = write_if_changed(PBXPROJ, build_pbxproj())
    write_scheme()
    verb = "Generated" if changed else "Up-to-date"
    print(f"{verb} {PBXPROJ} ({len(APP_SOURCES)} app files, {len(FONT_FILES)} fonts, {len(DATA_RESOURCES)} data files)")


if __name__ == "__main__":
    main()
