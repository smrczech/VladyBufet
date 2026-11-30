# kotlinx.serialization – zachovat vygenerované serializery DTO.
-keepattributes *Annotation*, InnerClasses, Signature, Exceptions
-keep,includedescriptorclasses class cz.bufet.data.remote.**$$serializer { *; }
-keepclassmembers class cz.bufet.data.remote.** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}

# Retrofit – suspend funkce rozhraní API.
-keep,allowobfuscation,allowshrinking interface retrofit2.Call
-keep,allowobfuscation,allowshrinking class retrofit2.Response
-keep,allowobfuscation,allowshrinking class kotlin.coroutines.Continuation
-keep interface cz.bufet.data.remote.BufetApi { *; }
