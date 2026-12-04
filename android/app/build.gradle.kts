plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.mobil.companion"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.mobil.companion"
        minSdk = 26
        targetSdk = 35
        versionCode = 13
        versionName = "0.6.3"
    }

    // Clé de signature stable : Android refuse une mise à jour signée par une autre clé.
    // En CI, elle vient des secrets du dépôt (MOBIL_KEYSTORE_B64, MOBIL_KEYSTORE_PASSWORD, MOBIL_KEY_ALIAS).
    val keystorePath = System.getenv("MOBIL_KEYSTORE")
    signingConfigs {
        if (!keystorePath.isNullOrBlank() && file(keystorePath).exists()) {
            create("mobil") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("MOBIL_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("MOBIL_KEY_ALIAS") ?: "mobil"
                keyPassword = System.getenv("MOBIL_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Sans clé fournie : clé de debug (installable, mais chaque machine a la sienne).
            signingConfig = signingConfigs.findByName("mobil") ?: signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}
