# Keep JNI entry points on NoticasCore and DeviceKeyStore so R8 never renames or strips them.
-keep class com.grupico.noticas.NoticasCore {
    native <methods>;
    public static <methods>;
}
-keep class com.grupico.noticas.DeviceKeyStore {
    public static <methods>;
}
# RecyclerView is instantiated in Java (not XML); only keep its LayoutManager constructors if needed.
-keepclassmembers class * extends androidx.recyclerview.widget.RecyclerView$LayoutManager {
    public <init>(android.content.Context, android.util.AttributeSet, int, int);
}
