package dagger.assisted

@Target(AnnotationTarget.VALUE_PARAMETER) @Retention(AnnotationRetention.RUNTIME) annotation class Assisted
@Target(AnnotationTarget.CONSTRUCTOR) @Retention(AnnotationRetention.RUNTIME) annotation class AssistedInject
