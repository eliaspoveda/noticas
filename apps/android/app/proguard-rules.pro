# Keep JNI entry points on NoticasCore so R8 never renames or strips native methods.
-keep class com.grupico.noticas.NoticasCore {
    native <methods>;
    public static <methods>;
}
# RecyclerView is instantiated in Java (not XML); only keep its LayoutManager constructors if needed.
-keepclassmembers class * extends androidx.recyclerview.widget.RecyclerView$LayoutManager {
    public <init>(android.content.Context, android.util.AttributeSet, int, int);
}
