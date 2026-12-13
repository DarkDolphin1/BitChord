package com.music.bitchord.data.listenbrainz

import com.music.bitchord.data.model.RecommendationProvider
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ListenBrainzRecommendationsTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `recommendation provider fromId defaults to youtube`() {
        assertEquals(RecommendationProvider.YOUTUBE, RecommendationProvider.fromId(null))
        assertEquals(RecommendationProvider.YOUTUBE, RecommendationProvider.fromId("unknown"))
        assertEquals(RecommendationProvider.LISTENBRAINZ, RecommendationProvider.fromId("listenbrainz"))
        assertEquals(RecommendationProvider.LISTENBRAINZ, RecommendationProvider.fromId("LISTENBRAINZ"))
    }

    @Test
    fun `parseCreatedForRefs extracts playlist mbid and title`() {
        val payload = json.parseToJsonElement(
            """
            {
              "playlists": [
                {
                  "playlist": {
                    "identifier": "https://listenbrainz.org/playlist/526bd613-fddd-4bd6-9137-ab709ac74cab",
                    "title": "Weekly Exploration for alice"
                  }
                },
                {
                  "playlist": {
                    "identifier": "invalid",
                    "title": "Bad"
                  }
                }
              ]
            }
            """.trimIndent(),
        ).jsonObject

        val refs = ListenBrainzRecommendations.parseCreatedForRefs(payload)
        assertEquals(1, refs.size)
        assertEquals("526bd613-fddd-4bd6-9137-ab709ac74cab", refs[0].mbid)
        assertEquals("Weekly Exploration for alice", refs[0].title)
    }

    @Test
    fun `parsePlaylistShelf deduplicates and preserves order`() {
        val payload = json.parseToJsonElement(
            """
            {
              "playlist": {
                "title": "Weekly Jams",
                "track": [
                  {
                    "title": "Glory Box",
                    "creator": "Portishead",
                    "album": "Dummy",
                    "duration": 306000,
                    "identifier": "https://musicbrainz.org/recording/e97f805a-ab48-4c52-855e-07049142113d",
                    "extension": {
                      "https://musicbrainz.org/doc/jspf#track": {
                        "additional_metadata": {
                          "caa_id": 829521842,
                          "caa_release_mbid": "76df3287-6cda-33eb-8e9a-044b5e15ffdd"
                        }
                      }
                    }
                  },
                  {
                    "title": "Glory Box",
                    "creator": "Portishead",
                    "identifier": "https://musicbrainz.org/recording/e97f805a-ab48-4c52-855e-07049142113d"
                  },
                  {
                    "title": "Roads",
                    "creator": "Portishead",
                    "duration": 302000,
                    "identifier": ["https://musicbrainz.org/recording/a6081bc1-2a76-4984-b21f-38bc3dcca3a5"]
                  }
                ]
              }
            }
            """.trimIndent(),
        ).jsonObject

        val shelf = ListenBrainzRecommendations.parsePlaylistShelf(payload, "Fallback")
        assertNotNull(shelf)
        assertEquals("Weekly Jams", shelf.title)
        assertEquals(2, shelf.items.size)
        assertEquals("Glory Box", shelf.items[0].title)
        assertEquals("Portishead", shelf.items[0].subtitle)
        assertEquals(306, shelf.items[0].durationSec)
        assertEquals(
            "https://coverartarchive.org/release/76df3287-6cda-33eb-8e9a-044b5e15ffdd/829521842-500.jpg",
            shelf.items[0].thumbnailUrl,
        )
        assertEquals("Roads", shelf.items[1].title)
        assertNull(shelf.items[1].thumbnailUrl)
    }

    @Test
    fun `cf recordings preserve score order and skip missing metadata`() {
        val cfJson = json.parseToJsonElement(
            """
            {
              "payload": {
                "mbids": [
                  {"recording_mbid": "526bd613-fddd-4bd6-9137-ab709ac74cab", "score": 9.5},
                  {"recording_mbid": "missing-mbid-0000-0000-000000000000", "score": 8.0},
                  {"recording_mbid": "a6081bc1-2a76-4984-b21f-38bc3dcca3a5", "score": 7.0}
                ]
              }
            }
            """.trimIndent(),
        ).jsonObject

        val metaJson = json.parseToJsonElement(
            """
            {
              "526bd613-fddd-4bd6-9137-ab709ac74cab": {
                "recording": {"name": "Track One", "length": 210000},
                "artist": {"name": "Artist One"},
                "release": {"name": "Album One", "caa_id": 123, "caa_release_mbid": "rel-1"}
              },
              "a6081bc1-2a76-4984-b21f-38bc3dcca3a5": {
                "recording": {"name": "Track Two", "length": 180000},
                "artist": {"artists": [{"name": "Artist Two"}]},
                "release": {"name": "Album Two"}
              }
            }
            """.trimIndent(),
        ).jsonObject

        val scored = ListenBrainzRecommendations.parseCfRecordingMbids(cfJson)
        val metadata = ListenBrainzRecommendations.parseRecordingMetadataMap(metaJson)
        val items = ListenBrainzRecommendations.buildCfShelfItems(scored, metadata)

        assertEquals(2, items.size)
        assertEquals("Track One", items[0].title)
        assertEquals("Artist One", items[0].subtitle)
        assertEquals("Track Two", items[1].title)
        assertEquals("Artist Two", items[1].subtitle)
    }

    @Test
    fun `fetchRecommendations rejects blank username`() = runBlocking {
        val result = ListenBrainzRecommendations.fetchRecommendations("   ")
        assertTrue(result.isFailure)
        val err = result.exceptionOrNull() as? ListenBrainzRecommendations.ListenBrainzException
        assertEquals(ListenBrainzRecommendations.ErrorKind.MISSING_USER, err?.kind)
    }
}
