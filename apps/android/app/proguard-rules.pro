# Keep JNI entry points on NoticasCore so R8 never renames or strips native methods.
-keep class com.grupico.noticas.NoticasCore {
    native <methods>;
    public static <methods>;
}
-keep class androidx.recyclerview.widget.** { *; }
