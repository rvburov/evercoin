import java.security.KeyFactory
import java.security.spec.X509EncodedKeySpec
import java.security.interfaces.RSAPublicKey
import java.util.Base64
import java.util.Properties

plugins {
    id("com.android.application") version "9.4.0"
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21"
}

val appVersion = Properties().apply {
    rootProject.file("version.properties").inputStream().use { load(it) }
}

val updatePublic = System.getenv("EVERCOIN_UPDATE_PUBLIC")?.let { path ->
    val pem = file(path).readText().trim()
    require(pem.startsWith("-----BEGIN PUBLIC KEY-----") && pem.endsWith("-----END PUBLIC KEY-----"))
    val value = pem.lines().drop(1).dropLast(1).joinToString("")
    require(value.matches(Regex("[A-Za-z0-9+/]+=*")))
    val key = KeyFactory.getInstance("RSA").generatePublic(
        X509EncodedKeySpec(Base64.getDecoder().decode(value)))
    require((key as RSAPublicKey).modulus.bitLength() >= 2048)
    value
}.orEmpty()

android {
    namespace = "org.evercoin.mobile"
    compileSdk = 36
    defaultConfig {
        applicationId = "org.evercoin.mobile"
        minSdk = 26
        targetSdk = 36
        versionCode = appVersion.getProperty("versionCode").toInt()
        versionName = appVersion.getProperty("versionName")
    }
    signingConfigs {
        create("release") {
            System.getenv("EVERCOIN_KEYSTORE_FILE")?.let { path ->
                storeFile = file(path)
                storePassword = System.getenv("EVERCOIN_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("EVERCOIN_KEY_ALIAS")
                keyPassword = System.getenv("EVERCOIN_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        debug {
            buildConfigField("String", "UPDATE_KEY", "\"\"")
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            buildConfigField("String", "UPDATE_KEY", "\"$updatePublic\"")
            signingConfig = signingConfigs.getByName("release").takeIf { it.storeFile != null }
        }
        create("play") {
            initWith(getByName("release"))
            buildConfigField("String", "UPDATE_KEY", "\"\"")
            applicationIdSuffix = ".play"
            matchingFallbacks += "release"
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    testOptions.unitTests.isIncludeAndroidResources = true
    sourceSets["release"].kotlin.srcDir("src/direct/java")
    sourceSets["debug"].kotlin.srcDir("src/direct/java")
    sourceSets["test"].resources.srcDir("../../../shared/fixtures")
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.09.00"))
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.compose.material3:material3")
    constraints {
        implementation("androidx.savedstate:savedstate:1.3.1")
        implementation("androidx.tracing:tracing:2.0.1")
        testImplementation("com.google.code.findbugs:jsr305:3.0.2")
        testImplementation("com.google.errorprone:error_prone_annotations:2.47.0")
        testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
        implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    }
    implementation("androidx.compose.material:material-icons-core:1.7.8")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("androidx.test.ext:junit:1.3.0")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("org.robolectric:robolectric:4.16")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.google.code.gson:gson:2.11.0")
}
