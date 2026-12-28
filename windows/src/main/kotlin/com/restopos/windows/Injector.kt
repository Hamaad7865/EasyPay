package com.restopos.windows

import android.content.Context
import dagger.assisted.AssistedInject
import java.lang.reflect.Constructor
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.ParameterizedType
import java.lang.reflect.Type
import javax.inject.Inject
import javax.inject.Provider
import javax.inject.Singleton

// Puts the till's parts together, as Hilt does on Android: a class marked
// @Inject is made by its constructor, each parameter made the same way, and
// one marked @Singleton is made once. What has no such constructor (the
// database, the server's clients) is told by the program (WindowsMain).
// InjectorTest makes every screen's model and every worker, so a part that
// cannot be put together is found by a test and not at a till.
class Injector(private val context: Context) {
    private val told = HashMap<Class<*>, () -> Any>()
    private val made = HashMap<Class<*>, Any>()
    private val making = ArrayDeque<Class<*>>()

    fun <T : Any> tell(type: Class<T>, how: () -> T) { told[type] = how }

    @Suppress("UNCHECKED_CAST")
    @Synchronized
    fun <T : Any> get(type: Class<T>): T {
        if (type == Context::class.java) return context as T
        if (type == Injector::class.java) return this as T
        made[type]?.let { return it as T }
        told[type]?.let { how -> return (how() as T).also { made[type] = it } }
        val one = make(type)
        if (type.isAnnotationPresent(Singleton::class.java)) made[type] = one
        return one
    }

    // Made afresh; `given` is what the maker has in hand (a worker's own parameters).
    @Suppress("UNCHECKED_CAST")
    @Synchronized
    fun <T : Any> make(type: Class<T>, vararg given: Any): T {
        check(type !in making) { "${type.name} needs itself: ${making.joinToString(" > ") { it.simpleName }}" }
        val how = maker(type) ?: error("${type.name} cannot be made: no constructor marked @Inject, and nothing was told of it")
        making.addLast(type)
        try {
            val parts = how.genericParameterTypes.map { p -> given.firstOrNull { p is Class<*> && p.isInstance(it) } ?: part(p) }
            how.isAccessible = true
            return try { how.newInstance(*parts.toTypedArray()) as T } catch (e: InvocationTargetException) { throw e.targetException }
        } finally {
            making.removeLast()
        }
    }

    private fun maker(type: Class<*>): Constructor<*>? = type.declaredConstructors.firstOrNull {
        it.isAnnotationPresent(Inject::class.java) || it.isAnnotationPresent(AssistedInject::class.java)
    }

    private fun part(p: Type): Any {
        if (p is ParameterizedType) {
            var of = p.actualTypeArguments.first()
            if (of is java.lang.reflect.WildcardType) of = of.upperBounds.first()
            val type = of as Class<*>
            when (p.rawType) {
                Provider::class.java -> return Provider { get(type) }
                dagger.Lazy::class.java -> { val it by lazy { get(type) }; return dagger.Lazy { it } }
            }
        }
        return get(p as? Class<*> ?: error("cannot make a $p"))
    }

    inline fun <reified T : Any> get(): T = get(T::class.java)

    companion object { lateinit var main: Injector }
}
