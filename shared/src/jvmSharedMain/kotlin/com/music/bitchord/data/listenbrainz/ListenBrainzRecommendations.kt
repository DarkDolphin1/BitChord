package com.music.bitchord.data.listenbrainz

import com.music.bitchord.data.DebugLog as Log
import com.music.bitchord.data.Http
import com.music.bitchord.data.model.HomeShelf
import com.music.bitchord.data.model.ShelfItem
import com.music.bitchord.data.model.ShelfLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.Request
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap

/**
 * Fetches personalized recommendations from the official ListenBrainz API:
 * 1. `GET /1/user/{user_name}/playlists/createdfor` + `GET /1/playlist/{playlist_mbid}`
 *    for ListenBrainz's generated recommendation playlists (Weekly Exploration, Weekly Jams, etc.).
 * 2. `GET /1/cf/recommendation/user/{user_name}/recording` + `GET /1/metadata/recording/`
 *    for raw collaborative-filtering recording recommendations ordered by score.
 *
 * All read endpoints used here are public for a given ListenBrainz username; an
 * optional user token is sent when available and can also resolve the username via
 * `GET /1/validate-token`.
 */
object ListenBrainzRecommendations {
    private const val TAG = "ListenBrainzRecs"
    private const val BASE_URL = "https://api.listenbrainz.org"
    private const val CACHE_TTL_MS = 10 * 60 * 1000L
    private const val MAX_CREATED_FOR_PLAYLISTS = 4
    private const val CF_RECORDING_COUNT = 30
    private const val METADATA_BATCH_SIZE = 25

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    enum class ErrorKind {
        MISSING_USER,
        INVALID_USER,
        UNAUTHORIZED,
        RATE_LIMITED,
        API_UNAVAILABLE,
        NETWORK_ERROR,
    }

    class ListenBrainzException(
        val kind: ErrorKind,
        override val message: String,
    ) : Exception(message)

    data class FeedResult(
        val shelves: List<HomeShelf>,
        val hasInsufficientHistory: Boolean = false,
    )

    private data class CachedFeed(
        val result: FeedResult,
        val fetchedAtMs: Long,
    )

    private val feedCache = ConcurrentHashMap<String, CachedFeed>()

    fun clearCache(username: String? = null) {
        if (username == null) {
            feedCache.clear()
        } else {
            feedCache.remove(username.trim().lowercase())
        }
    }

    /**
     * Validates a ListenBrainz user token via `GET /1/validate-token` and
     * returns the associated `user_name` if valid.
     */
    suspend fun validateToken(token: String): Result<String> = withContext(Dispatchers.IO) {
        val trimmed = token.trim()
        if (trimmed.isEmpty()) {
            return@withContext Result.failure(
                ListenBrainzException(ErrorKind.UNAUTHORIZED, "ListenBrainz token is empty."),
            )
        }
        val request = Request.Builder()
            .url("$BASE_URL/1/validate-token")
            .get()
            .addHeader("Authorization", "Token $trimmed")
            .build()

        executeText(request).mapCatching { (code, body) ->
            if (code == 401 || code == 403) {
                throw ListenBrainzException(ErrorKind.UNAUTHORIZED, "Invalid ListenBrainz token.")
            }
            if (code == 429) {
                throw ListenBrainzException(ErrorKind.RATE_LIMITED, "ListenBrainz rate limit reached. Try again shortly.")
            }
            if (code !in 200..299) {
                throw ListenBrainzException(ErrorKind.API_UNAVAILABLE, "ListenBrainz returned HTTP $code.")
            }
            val obj = json.parseToJsonElement(body).jsonObject
            val valid = obj["valid"]?.jsonPrimitive?.booleanOrNull == true
            val userName = obj["user_name"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            if (!valid || userName.isEmpty()) {
                throw ListenBrainzException(ErrorKind.UNAUTHORIZED, "ListenBrainz token is invalid.")
            }
            userName
        }
    }

    /**
     * Fetches personalized ListenBrainz recommendations for [username].
     * Preserves ListenBrainz's ordering, deduplicates tracks, and caches results
     * in memory for [CACHE_TTL_MS] unless [forceRefresh] is true.
     */
    suspend fun fetchRecommendations(
        username: String,
        token: String? = null,
        forceRefresh: Boolean = false,
    ): Result<FeedResult> = withContext(Dispatchers.IO) {
        val cleanUser = username.trim()
        if (cleanUser.isEmpty()) {
            return@withContext Result.failure(
                ListenBrainzException(ErrorKind.MISSING_USER, "Enter your ListenBrainz username or token in Account settings."),
            )
        }

        val cacheKey = cleanUser.lowercase()
        val now = System.currentTimeMillis()
        if (!forceRefresh) {
            feedCache[cacheKey]?.let { cached ->
                if (now - cached.fetchedAtMs < CACHE_TTL_MS) {
                    return@withContext Result.success(cached.result)
                }
            }
        }

        runCatching {
            coroutineScope {
                val createdForDeferred = async { fetchCreatedForShelves(cleanUser, token) }
                val cfDeferred = async { fetchCfRecommendationShelf(cleanUser, token) }

                val createdFor = createdForDeferred.await()
                val cfResult = cfDeferred.await()

                val shelves = buildList {
                    cfResult.shelf?.let { add(it) }
                    addAll(createdFor)
                }

                val result = FeedResult(
                    shelves = shelves,
                    hasInsufficientHistory = shelves.isEmpty() && cfResult.noContent,
                )
                feedCache[cacheKey] = CachedFeed(result, System.currentTimeMillis())
                result
            }
        }
    }

    private suspend fun fetchCreatedForShelves(
        username: String,
        token: String?,
    ): List<HomeShelf> {
        val encoded = encodePathSegment(username)
        val request = buildGet("$BASE_URL/1/user/$encoded/playlists/createdfor?count=10", token)
        val (code, body) = executeText(request).getOrThrow()
        when (code) {
            404 -> throw ListenBrainzException(ErrorKind.INVALID_USER, "ListenBrainz user \"$username\" was not found.")
            429 -> throw ListenBrainzException(ErrorKind.RATE_LIMITED, "ListenBrainz rate limit reached. Try again shortly.")
            401, 403 -> throw ListenBrainzException(ErrorKind.UNAUTHORIZED, "ListenBrainz rejected the provided token.")
            in 500..599 -> throw ListenBrainzException(ErrorKind.API_UNAVAILABLE, "ListenBrainz is temporarily unavailable (HTTP $code).")
        }
        if (code !in 200..299 || body.isBlank()) return emptyList()

        val root = json.parseToJsonElement(body).jsonObject
        val playlistRefs = parseCreatedForRefs(root).take(MAX_CREATED_FOR_PLAYLISTS)
        if (playlistRefs.isEmpty()) return emptyList()

        return coroutineScope {
            playlistRefs.map { ref ->
                async {
                    runCatching { fetchPlaylistShelf(ref, token) }.getOrNull()
                }
            }.awaitAll().filterNotNull()
        }
    }

    private suspend fun fetchPlaylistShelf(
        ref: PlaylistRef,
        token: String?,
    ): HomeShelf? {
        val encoded = encodePathSegment(ref.mbid)
        val request = buildGet("$BASE_URL/1/playlist/$encoded", token)
        val (code, body) = executeText(request).getOrNull() ?: return null
        if (code !in 200..299 || body.isBlank()) return null

        val root = json.parseToJsonElement(body).jsonObject
        return parsePlaylistShelf(root, fallbackTitle = ref.title)
    }

    private data class CfShelfOutcome(
        val shelf: HomeShelf?,
        val noContent: Boolean,
    )

    private suspend fun fetchCfRecommendationShelf(
        username: String,
        token: String?,
    ): CfShelfOutcome {
        val encoded = encodePathSegment(username)
        val request = buildGet(
            "$BASE_URL/1/cf/recommendation/user/$encoded/recording?count=$CF_RECORDING_COUNT",
            token,
        )
        val (code, body) = executeText(request).getOrThrow()
        when (code) {
            204 -> return CfShelfOutcome(shelf = null, noContent = true)
            404 -> throw ListenBrainzException(ErrorKind.INVALID_USER, "ListenBrainz user \"$username\" was not found.")
            429 -> throw ListenBrainzException(ErrorKind.RATE_LIMITED, "ListenBrainz rate limit reached. Try again shortly.")
            401, 403 -> throw ListenBrainzException(ErrorKind.UNAUTHORIZED, "ListenBrainz rejected the provided token.")
            in 500..599 -> throw ListenBrainzException(ErrorKind.API_UNAVAILABLE, "ListenBrainz is temporarily unavailable (HTTP $code).")
        }
        if (code !in 200..299 || body.isBlank()) {
            return CfShelfOutcome(shelf = null, noContent = false)
        }

        val root = json.parseToJsonElement(body).jsonObject
        val scoredMbids = parseCfRecordingMbids(root)
        if (scoredMbids.isEmpty()) {
            return CfShelfOutcome(shelf = null, noContent = true)
        }

        val metadata = fetchRecordingMetadata(scoredMbids.map { it.mbid }, token)
        val items = buildCfShelfItems(scoredMbids, metadata)
        if (items.isEmpty()) {
            return CfShelfOutcome(shelf = null, noContent = false)
        }

        return CfShelfOutcome(
            shelf = HomeShelf(
                title = "Recommended for You",
                subtitle = "Personalized by ListenBrainz",
                items = items,
                layout = ShelfLayout.LIST,
            ),
            noContent = false,
        )
    }

    private suspend fun fetchRecordingMetadata(
        mbids: List<String>,
        token: String?,
    ): Map<String, RecordingMeta> = coroutineScope {
        mbids.distinct()
            .chunked(METADATA_BATCH_SIZE)
            .map { chunk ->
                async {
                    val joined = chunk.joinToString(",")
                    val request = buildGet(
                        "$BASE_URL/1/metadata/recording/?recording_mbids=$joined&inc=artist+release",
                        token,
                    )
                    val (code, body) = executeText(request).getOrNull() ?: return@async emptyMap()
                    if (code !in 200..299 || body.isBlank()) return@async emptyMap()
                    parseRecordingMetadataMap(json.parseToJsonElement(body).jsonObject)
                }
            }
            .awaitAll()
            .fold(mutableMapOf<String, RecordingMeta>()) { acc, part ->
                acc.putAll(part)
                acc
            }
    }

    // ---- JSON Parsing Helpers (internal for unit testing) ----

    internal data class PlaylistRef(val mbid: String, val title: String)
    internal data class ScoredRecording(val mbid: String, val score: Double)
    internal data class RecordingMeta(
        val title: String,
        val artist: String,
        val albumName: String?,
        val durationSec: Int?,
        val thumbnailUrl: String?,
    )

    internal fun parseCreatedForRefs(root: JsonObject): List<PlaylistRef> {
        val playlists = root["playlists"]?.jsonArray ?: return emptyList()
        return playlists.mapNotNull { entry ->
            val playlist = entry.jsonObject["playlist"]?.jsonObject ?: return@mapNotNull null
            val identifier = playlist["identifier"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val mbid = extractMbidFromUrl(identifier) ?: return@mapNotNull null
            val title = playlist["title"]?.jsonPrimitive?.contentOrNull?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: "ListenBrainz Mix"
            PlaylistRef(mbid = mbid, title = title)
        }
    }

    internal fun parsePlaylistShelf(root: JsonObject, fallbackTitle: String): HomeShelf? {
        val playlist = root["playlist"]?.jsonObject ?: return null
        val title = playlist["title"]?.jsonPrimitive?.contentOrNull?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: fallbackTitle
        val tracks = playlist["track"]?.jsonArray ?: return null

        val seenKeys = HashSet<String>()
        val items = tracks.mapNotNull { el ->
            val obj = el.jsonObject
            val trackTitle = obj["title"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                ?: return@mapNotNull null
            val artist = obj["creator"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val album = obj["album"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
            val durationMs = obj["duration"]?.jsonPrimitive?.longOrNull
            val durationSec = durationMs?.takeIf { it > 0 }?.let { (it / 1000L).toInt() }

            val recordingMbid = extractRecordingMbid(obj["identifier"])
            val ext = obj["extension"]?.jsonObject
                ?.get("https://musicbrainz.org/doc/jspf#track")?.jsonObject
            val additional = ext?.get("additional_metadata")?.jsonObject
            val caaId = additional?.get("caa_id")?.jsonPrimitive?.longOrNull
            val caaReleaseMbid = additional?.get("caa_release_mbid")?.jsonPrimitive?.contentOrNull
            val thumb = coverArtUrl(caaReleaseMbid, caaId)

            val dedupeKey = recordingMbid ?: "${trackTitle.lowercase()}|${artist.lowercase()}"
            if (!seenKeys.add(dedupeKey)) return@mapNotNull null

            ShelfItem(
                title = trackTitle,
                subtitle = artist.ifEmpty { album.orEmpty() },
                thumbnailUrl = thumb,
                videoId = null,
                browseId = null,
                recordingMbid = recordingMbid,
                durationSec = durationSec,
                albumName = album,
            )
        }

        if (items.isEmpty()) return null
        return HomeShelf(
            title = title,
            subtitle = "Created for you by ListenBrainz",
            items = items,
            layout = ShelfLayout.LIST,
        )
    }

    internal fun parseCfRecordingMbids(root: JsonObject): List<ScoredRecording> {
        val mbids = root["payload"]?.jsonObject?.get("mbids")?.jsonArray ?: return emptyList()
        val seen = HashSet<String>()
        return mbids.mapNotNull { el ->
            val obj = el.jsonObject
            val mbid = obj["recording_mbid"]?.jsonPrimitive?.contentOrNull?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: return@mapNotNull null
            if (!seen.add(mbid)) return@mapNotNull null
            val score = obj["score"]?.jsonPrimitive?.doubleOrNull ?: 0.0
            ScoredRecording(mbid = mbid, score = score)
        }
    }

    internal fun parseRecordingMetadataMap(root: JsonObject): Map<String, RecordingMeta> {
        val result = mutableMapOf<String, RecordingMeta>()
        for ((mbid, value) in root) {
            val obj = value as? JsonObject ?: continue
            val recording = obj["recording"]?.jsonObject
            val artistObj = obj["artist"]?.jsonObject
            val releaseObj = obj["release"]?.jsonObject

            val title = recording?.get("name")?.jsonPrimitive?.contentOrNull?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: continue
            val artist = artistObj?.get("name")?.jsonPrimitive?.contentOrNull?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: artistObj?.get("artists")?.jsonArray?.firstOrNull()?.jsonObject
                    ?.get("name")?.jsonPrimitive?.contentOrNull?.trim()
                ?: recording["rels"]?.jsonArray?.firstOrNull()?.jsonObject
                    ?.get("artist_name")?.jsonPrimitive?.contentOrNull?.trim()
                ?: releaseObj?.get("album_artist_name")?.jsonPrimitive?.contentOrNull?.trim()
                ?: ""

            val albumName = releaseObj?.get("name")?.jsonPrimitive?.contentOrNull?.trim()
                ?.takeIf { it.isNotEmpty() }
            val durationMs = recording["length"]?.jsonPrimitive?.longOrNull
            val durationSec = durationMs?.takeIf { it > 0 }?.let { (it / 1000L).toInt() }
            val caaId = releaseObj?.get("caa_id")?.jsonPrimitive?.longOrNull
            val caaReleaseMbid = releaseObj?.get("caa_release_mbid")?.jsonPrimitive?.contentOrNull
                ?: releaseObj?.get("mbid")?.jsonPrimitive?.contentOrNull
            val thumb = coverArtUrl(caaReleaseMbid, caaId)

            result[mbid] = RecordingMeta(
                title = title,
                artist = artist,
                albumName = albumName,
                durationSec = durationSec,
                thumbnailUrl = thumb,
            )
        }
        return result
    }

    internal fun buildCfShelfItems(
        scored: List<ScoredRecording>,
        metadata: Map<String, RecordingMeta>,
    ): List<ShelfItem> {
        val seen = HashSet<String>()
        return scored.mapNotNull { rec ->
            val meta = metadata[rec.mbid] ?: return@mapNotNull null
            val dedupeKey = "${meta.title.lowercase()}|${meta.artist.lowercase()}"
            if (!seen.add(dedupeKey)) return@mapNotNull null
            ShelfItem(
                title = meta.title,
                subtitle = meta.artist,
                thumbnailUrl = meta.thumbnailUrl,
                videoId = null,
                browseId = null,
                recordingMbid = rec.mbid,
                durationSec = meta.durationSec,
                albumName = meta.albumName,
            )
        }
    }

    private fun extractRecordingMbid(identifierEl: JsonElement?): String? {
        val raw = when (identifierEl) {
            is JsonArray -> identifierEl.firstOrNull()?.jsonPrimitive?.contentOrNull
            else -> identifierEl?.jsonPrimitive?.contentOrNull
        } ?: return null
        return extractMbidFromUrl(raw)
    }

    private fun extractMbidFromUrl(url: String): String? {
        val trimmed = url.trim().trimEnd('/')
        val segment = trimmed.substringAfterLast('/')
        return segment.takeIf { it.length >= 32 && it.contains('-') }
    }

    internal fun coverArtUrl(caaReleaseMbid: String?, caaId: Long?): String? {
        val release = caaReleaseMbid?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val id = caaId?.takeIf { it > 0 } ?: return null
        return "https://coverartarchive.org/release/$release/$id-500.jpg"
    }

    private fun buildGet(url: String, token: String?): Request =
        Request.Builder()
            .url(url)
            .get()
            .apply {
                val cleanToken = token?.trim().orEmpty()
                if (cleanToken.isNotEmpty()) {
                    addHeader("Authorization", "Token $cleanToken")
                }
            }
            .build()

    private fun executeText(request: Request): Result<Pair<Int, String>> =
        try {
            Http.client.newCall(request).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                Result.success(resp.code to body)
            }
        } catch (ex: IOException) {
            Log.w(TAG, "Network error calling ${request.url}: ${ex.message}")
            Result.failure(
                ListenBrainzException(
                    ErrorKind.NETWORK_ERROR,
                    "Could not reach ListenBrainz. Check your internet connection.",
                ),
            )
        } catch (ex: Exception) {
            Log.w(TAG, "Request failed for ${request.url}: ${ex.message}")
            Result.failure(
                ListenBrainzException(
                    ErrorKind.API_UNAVAILABLE,
                    ex.message ?: "ListenBrainz request failed.",
                ),
            )
        }

    private fun encodePathSegment(value: String): String =
        URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
