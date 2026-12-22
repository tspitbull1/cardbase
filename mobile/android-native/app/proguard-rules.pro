-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keep class com.guppylm.cardbase.nativeapp.widget.** { *; }
-keep class com.guppylm.cardbase.nativeapp.wallpaper.** { *; }
-keep class com.guppylm.cardbase.nativeapp.data.** { *; }
-keep class * extends androidx.room.RoomDatabase {
    <init>(...);
    *;
}
-keep class androidx.room.** { *; }
-keep class androidx.work.** { *; }
-keep class * extends androidx.work.ListenableWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep class * extends androidx.startup.Initializer {
    <init>();
}
-keep class androidx.startup.** { *; }
-keep class androidx.sqlite.** { *; }
