// WorkManager, as far as the till uses it: work under a name, once or again
// and again, only while there is a network, and later each time when it asks
// to be tried again. It lives as long as the program does; the till starts
// its work again when it opens (SyncScheduler.startPeriodic, and pullNow at
// the start, which sends first whatever still waits to go up).
package androidx.work

import android.content.Context
import android.net.ConnectivityManager
import com.restopos.windows.Injector
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class Data(private val held: Map<String, Any?>) {
    fun getBoolean(key: String, otherwise: Boolean) = held[key] as? Boolean ?: otherwise
    @Suppress("UNCHECKED_CAST") fun getStringArray(key: String): Array<String>? = held[key] as? Array<String>
}
fun workDataOf(vararg pairs: Pair<String, Any?>) = Data(mapOf(*pairs))

class WorkerParameters(val inputData: Data)

abstract class CoroutineWorker(val applicationContext: Context, private val params: WorkerParameters) {
    val inputData: Data get() = params.inputData
    abstract suspend fun doWork(): Result

    sealed class Result {
        class Success(val data: Data) : Result()
        data object Failure : Result()
        data object Retry : Result()
        companion object {
            fun success(data: Data = Data(emptyMap())): Result = Success(data)
            fun failure(): Result = Failure
            fun retry(): Result = Retry
        }
    }
}

enum class NetworkType { CONNECTED }
enum class BackoffPolicy { EXPONENTIAL }
enum class ExistingWorkPolicy { REPLACE, KEEP, APPEND_OR_REPLACE }
enum class ExistingPeriodicWorkPolicy { KEEP }
class Constraints(val online: Boolean) {
    class Builder { private var online = false; fun setRequiredNetworkType(t: NetworkType) = apply { online = true }; fun build() = Constraints(online) }
}

class WorkInfo(val state: State, val outputData: Data) {
    enum class State { ENQUEUED, RUNNING, SUCCEEDED, FAILED, CANCELLED; val isFinished get() = this == SUCCEEDED || this == FAILED || this == CANCELLED }
}

class WorkRequest(val worker: Class<out CoroutineWorker>, val every: Long?, val online: Boolean, val input: Data, val backoff: Long, val first: Long) { val id: UUID = UUID.randomUUID() }

class WorkBuilder(private val worker: Class<out CoroutineWorker>, private val every: Long?) {
    private var online = false
    private var input = Data(emptyMap())
    private var backoff = 30_000L
    private var first = 0L
    fun setConstraints(c: Constraints) = apply { online = c.online }
    fun setInputData(d: Data) = apply { input = d }
    fun setBackoffCriteria(p: BackoffPolicy, n: Long, unit: TimeUnit) = apply { backoff = unit.toMillis(n) }
    fun setInitialDelay(n: Long, unit: TimeUnit) = apply { first = unit.toMillis(n) }
    fun build() = WorkRequest(worker, every, online, input, backoff, first)
}
inline fun <reified W : CoroutineWorker> OneTimeWorkRequestBuilder() = WorkBuilder(W::class.java, null)
inline fun <reified W : CoroutineWorker> PeriodicWorkRequestBuilder(n: Long, unit: TimeUnit) = WorkBuilder(W::class.java, unit.toMillis(n))

class WorkManager private constructor(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private class Held(val id: UUID, val job: Job) { @Volatile var begun = false }
    private val named = HashMap<String, List<Held>>()
    private val infos = ConcurrentHashMap<UUID, WorkInfo>()

    @Synchronized
    fun enqueueUniqueWork(name: String, policy: ExistingWorkPolicy, r: WorkRequest) {
        val left = named[name].orEmpty().filter { it.job.isActive }
        when (policy) {
            ExistingWorkPolicy.KEEP -> if (left.isNotEmpty()) return
            ExistingWorkPolicy.REPLACE -> { left.forEach { it.job.cancel() }; start(name, r, emptyList(), left.map { it.job }); return }
            // one that has not begun runs after everything asked so far: a second behind it would do nothing more
            ExistingWorkPolicy.APPEND_OR_REPLACE -> if (left.any { !it.begun }) return
        }
        start(name, r, left, left.map { it.job })
    }

    @Synchronized
    fun enqueueUniquePeriodicWork(name: String, policy: ExistingPeriodicWorkPolicy, r: WorkRequest) {
        if (named[name].orEmpty().any { it.job.isActive }) return
        start(name, r, emptyList(), emptyList())
    }

    @Synchronized
    fun cancelUniqueWork(name: String) { named.remove(name)?.forEach { it.job.cancel() } }

    // Everything stopped, for the program's end and a test's.
    @Synchronized
    fun stopAll() { named.values.flatten().forEach { it.job.cancel() }; named.clear() }

    fun getWorkInfoById(id: UUID): Future<WorkInfo?> = CompletableFuture.completedFuture(infos[id])

    private fun start(name: String, r: WorkRequest, left: List<Held>, after: List<Job>) {
        infos[r.id] = WorkInfo(WorkInfo.State.ENQUEUED, Data(emptyMap()))
        lateinit var held: Held
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                after.forEach { it.join() }
                run(r, held)
            } catch (e: CancellationException) {
                infos[r.id] = WorkInfo(WorkInfo.State.CANCELLED, Data(emptyMap()))
                throw e
            }
        }
        held = Held(r.id, job)
        named[name] = left + held
        job.start()
    }

    private suspend fun run(r: WorkRequest, held: Held) {
        delay(r.first)
        var tries = 0
        while (true) {
            if (r.online) while (context.getSystemService(ConnectivityManager::class.java).activeNetwork == null) delay(3000)
            held.begun = true
            infos[r.id] = WorkInfo(WorkInfo.State.RUNNING, Data(emptyMap()))
            val result = try {
                Injector.main.make(r.worker, context, WorkerParameters(r.input)).doWork()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                // as on Android: work that breaks has failed, and the till goes on
                CoroutineWorker.Result.failure()
            }
            if (result is CoroutineWorker.Result.Retry) {
                infos[r.id] = WorkInfo(WorkInfo.State.ENQUEUED, Data(emptyMap()))
                delay((r.backoff shl minOf(tries++, 10)).coerceIn(10_000L, 5 * 3_600_000L))
                continue
            }
            tries = 0
            if (r.every == null) {
                infos[r.id] = if (result is CoroutineWorker.Result.Success) WorkInfo(WorkInfo.State.SUCCEEDED, result.data) else WorkInfo(WorkInfo.State.FAILED, Data(emptyMap()))
                return
            }
            infos[r.id] = WorkInfo(WorkInfo.State.ENQUEUED, Data(emptyMap()))
            delay(r.every)
        }
    }

    companion object {
        private var one: WorkManager? = null
        @Synchronized fun getInstance(context: Context): WorkManager = one ?: WorkManager(context.also { }).also { one = it }
    }
}
