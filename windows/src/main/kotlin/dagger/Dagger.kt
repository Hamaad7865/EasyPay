@file:Suppress("unused")
// The Android till is put together by Hilt, which Windows does not have. Its
// annotations are declared here, and com.restopos.windows.Injector does the
// putting together from the same annotated constructors.
package dagger

fun interface Lazy<T> { fun get(): T }
