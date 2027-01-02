import { hasGenre } from './lib/genreSelection.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import ePub from 'epubjs'

import { supabase } from './supabase'
import { resolveMediaSource, resolveBookSource } from './lib/secureMedia'
import { isCurrentMediaSource, shouldReconnectMediaStream, shouldRefreshPreviouslyPlayableSource, shouldStartMediaAutoplay } from './lib/mediaSourceGuard.js'
import { getMediaResourceDiagnostics } from './lib/mediaResourceDiagnostics.js'
import { classifyPlaybackFailure } from './lib/playbackFailureClassification.js'
import { shouldAutoPlayNext } from './lib/audioAutoNext.js'
import { createMediaSessionMetadata, getMediaSessionSeekTarget, isFrozenPagePlayInterruption, syncMediaSessionPositionState } from './lib/mediaSession.js'
import { getAuthRedirectUrl } from './lib/authRedirect'
import { PASSWORD_RESET_PATH, getAuthRecoveryParams, cleanAuthCallbackUrl } from './lib/authRecovery'
import Auth from './Auth'
import AccountSettings from './AccountSettings'
import AdminPanel from './AdminPanel'
import AdUnlockModal from './components/AdUnlockModal'
import { showRewardedAd } from './lib/rewardedAds'
import { getAnalyticsSessionId, linkAnalyticsSessionToUser, normalizeStoryAnalyticsId, trackUserActivity } from './lib/analytics'
import { contentStatusLabel, normalizeContentStatus } from './lib/contentStatus.js'
import { applyAppearanceToDocument } from './lib/appearance.js'
import PaymentModal from './components/PaymentModal'
import PasswordInput from './components/PasswordInput'
import WebPushPrompt from './components/WebPushPrompt'
import CoverImage from './components/CoverImage.jsx'
import { syncStoryLibrary } from './lib/webPush'

import {
  resolveAccessType,
  accessLabel,
  canAccess,
  adsKeyFor,
  loadUnlockedAds,
  saveUnlockedAd,
  saveUnlockedAdUntil,
} from './lib/accessControl'
import { getActiveUnlockExpiry, formatUnlockTimeRemaining } from './lib/unlockCountdown.js'
import { getVipAccessCountdown, getVipExpiryTimerDelay } from './lib/vipGrantCountdown.js'

import {
  downloadStorageFile,
  getStoragePathFromPublicUrl,
} from './lib/storageUpload'

import {
  fetchTelegramContent,
  subscribeToTelegramContent,
} from './lib/telegramContent'
import {
  CONTENT_ACCESS_SETTINGS_KEY,
  normalizeContentAccessSettings,
  loadCachedContentAccessSettings,
  isEpisodePreviewFree,
  isBookPreviewPageFree,
} from './lib/contentAccessSettings'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'

import './App.css'
import './hjDesignSystem.css'
import './hjMotion.css'

// Keep a failed optional reader dependency from taking down the entire shell.
const safeWindow = typeof window !== 'undefined' ? window : null

// The streaming service is deployed separately. Use its stable Vercel project URL
// instead of pinning the website to an immutable deployment URL.
import { STREAMING_SERVER_URL } from './lib/streamingUrl'

try {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString()
} catch (error) {
  console.error('PDF worker configuration failed:', error)
}

const PDF_OPTIONS = Object.freeze({
  cMapUrl: `https://unpkg.com/pdfjs-dist@${pdfjs.version}/cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `https://unpkg.com/pdfjs-dist@${pdfjs.version}/standard_fonts/`,
})

async function upsertTelegramSourceMapping({ mediaKind, sourcePeerId, messageId, accessHash, documentId, fileSize, mimeType, fileName }) {
  const peerId = String(sourcePeerId || '').trim()
  const parsedMessageId = Number(messageId)
  const hash = String(accessHash || '').trim()
  const telegramDocumentId = String(documentId || '').trim()
  const parsedFileSize = Number(fileSize)
  const contentType = String(mimeType || '').trim().toLowerCase()
  const safeFileName = String(fileName || '').trim()
  if (!['audio', 'video', 'document'].includes(mediaKind) ||
      !/^-100\d+$/.test(peerId) ||
      !Number.isSafeInteger(parsedMessageId) || parsedMessageId <= 0 ||
      !/^-?\d+$/.test(hash) || hash === '0' ||
      !/^[1-9]\d*$/.test(telegramDocumentId) ||
      !Number.isSafeInteger(parsedFileSize) || parsedFileSize <= 0 ||
      !contentType || !safeFileName) {
    throw new Error('Telegram source metadata is incomplete. Re-scan the channel and retry the import.')
  }

  const { error } = await supabase
    .from('telegram_source_mappings')
    .upsert({
      media_kind: mediaKind,
      source_peer_id: peerId,
      message_id: parsedMessageId,
      source_access_hash: hash,
      document_id: telegramDocumentId,
      file_size: parsedFileSize,
      mime_type: contentType,
      file_name: safeFileName,
    }, { onConflict: 'media_kind,source_peer_id,message_id' })

  if (error) throw error
}

async function persistBookTelegramMappings(book) {
  const mappings = []
  const add = (peerId, messageId, accessHash, documentId, fileSize, mimeType, fileName) => {
    if (!peerId && !messageId && !accessHash) return
    // Existing volume JSON is intentionally sanitized; a missing private
    // mapping value means the mapping was already persisted during import.
    if (!accessHash || !documentId || !fileSize || !mimeType || !fileName) return
    mappings.push(upsertTelegramSourceMapping({
      mediaKind: 'document',
      sourcePeerId: peerId,
      messageId,
      accessHash,
      documentId,
      fileSize,
      mimeType,
      fileName,
    }))
  }

  add(
    book?.telegram_source_peer_id,
    book?.telegram_message_id,
    book?.telegram_source_access_hash,
    book?.telegram_source_document_id,
    book?.telegram_source_file_size,
    book?.telegram_source_mime_type,
    book?.telegram_source_file_name
  )
  for (const volume of Array.isArray(book?.volumes) ? book.volumes : []) {
    add(
      volume?.telegramSourcePeerId,
      volume?.telegramMessageId,
      volume?.telegramSourceAccessHash,
      volume?.telegramSourceDocumentId,
      volume?.telegramSourceFileSize,
      volume?.telegramSourceMimeType,
      volume?.telegramSourceFileName
    )
  }
  await Promise.all(mappings)
}

function stripTelegramVolumeCredentials(volumes) {
  return (Array.isArray(volumes) ? volumes : []).map((volume) => {
    const {
      telegramSourceAccessHash,
      telegram_source_access_hash,
      telegramSourceDocumentId,
      telegramSourceFileSize,
      telegramSourceMimeType,
      telegramSourceFileName,
      telegram_source_document_id,
      telegram_source_file_size,
      telegram_source_mime_type,
      telegram_source_file_name,
      ...safeVolume
    } = volume || {}
    return safeVolume
  })
}

const PASSWORD_RECOVERY_SESSION_KEY = 'hj_password_recovery_active_v1'

const hasPasswordRecoveryMarker = () => {
  if (typeof window === 'undefined') return false
  try {
    return window.sessionStorage.getItem(PASSWORD_RECOVERY_SESSION_KEY) === '1'
  } catch {
    return false
  }
}

const setPasswordRecoveryMarker = (active) => {
  if (typeof window === 'undefined') return
  try {
    if (active) window.sessionStorage.setItem(PASSWORD_RECOVERY_SESSION_KEY, '1')
    else window.sessionStorage.removeItem(PASSWORD_RECOVERY_SESSION_KEY)
  } catch {}
}

const ACCOUNT_SETTINGS_KEY = 'hj_account_settings_v2'
const DEFAULT_ACCOUNT_SETTINGS = Object.freeze({
  sleepTimer: 0,
  audioVolume: 1,
  audioSpeed: 1,
  audioAutoplay: false,
  audioRememberPosition: true,
  videoVolume: 1,
  videoSpeed: 1,
  videoAutoplay: false,
  videoRememberPosition: true,
  ttsVolume: 1,
  ttsSpeed: 1,
  tamilVoice: 'ta-IN-PallaviNeural',
  englishVoice: 'en-IN-NeerjaNeural',
  readerTheme: 'dark',
  readerFontSize: 100,
  readerPdfScale: 1,
  readerRememberPosition: true,
  reducedMotion: false,
  dataSaver: false,
})

const readAccountSettings = (userId, user = null) => {
  const fallback = { ...DEFAULT_ACCOUNT_SETTINGS }
  if (!userId || typeof window === 'undefined') return fallback
  try {
    const local = JSON.parse(localStorage.getItem(ACCOUNT_SETTINGS_KEY + ':' + userId) || '{}')
    const cloud = user?.user_metadata?.hj_settings
    const localSource = local && typeof local === 'object' ? local : {}
    const cloudSource = cloud && typeof cloud === 'object' ? cloud : {}
    return { ...fallback, ...localSource, ...cloudSource }
  } catch {
    return fallback
  }
}

// Keep wall-clock reads outside the React component render scope.
const getPlaybackClockNow = () => Date.now()

const APP_ROUTE_SESSION_KEY = 'hj_app_route_v1'

const readAppRouteSnapshot = () => {
  if (typeof window === 'undefined') return null
  try {
    const value = JSON.parse(window.sessionStorage.getItem(APP_ROUTE_SESSION_KEY) || 'null')
    if (!value || typeof value !== 'object') return null
    const allowedPages = ['home', 'books', 'videos', 'vip', 'library', 'account', 'account-settings', 'story', 'book-details', 'video-details']
    if (!allowedPages.includes(value.page)) return null
    return value
  } catch {
    return null
  }
}

const writeAppRouteSnapshot = (snapshot) => {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(APP_ROUTE_SESSION_KEY, JSON.stringify(snapshot))
  } catch {}
}

const PLAYER_SESSION_STORAGE_KEY = 'hj_player_session_v1'

const savePlayerSessionSnapshot = ({ story, episode, position = 0 }) => {
  if (!story || !episode || typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(PLAYER_SESSION_STORAGE_KEY, JSON.stringify({
      storyId: String(story.id),
      episodeId: episode.id == null ? null : String(episode.id),
      episodeNumber: Number(episode.number),
      type: episode.type === 'video' ? 'video' : 'audio',
      position: Math.max(0, Number(position) || 0),
      savedAt: Date.now(),
    }))
  } catch {}
}

const readPlayerSessionSnapshot = () => {
  if (typeof window === 'undefined') return null
  try {
    const snapshot = JSON.parse(window.sessionStorage.getItem(PLAYER_SESSION_STORAGE_KEY) || 'null')
    if (!snapshot || !snapshot.storyId || !['audio', 'video'].includes(snapshot.type)) return null
    if (!Number.isFinite(Number(snapshot.savedAt)) || Date.now() - Number(snapshot.savedAt) > 24 * 60 * 60 * 1000) return null
    return snapshot
  } catch {
    return null
  }
}

const clearPlayerSessionSnapshot = () => {
  try { window.sessionStorage.removeItem(PLAYER_SESSION_STORAGE_KEY) } catch {}
}

const getMediaPositionKey = (episode) => {
  if (!episode) return ''
  return 'hj_media_position_v2:' + (episode.type || 'audio') + ':' + (episode.storyId || episode.story_id || 'story') + ':' + (episode.number || episode.id || 0)
}

const getReaderPositionKey = (book) => {
  if (!book) return ''
  const id = book.id ?? book.filePath ?? book.file ?? book.title ?? ''
  return 'hj_reader_position_v1:' + String(book.type || 'book') + ':' + String(id)
}

/* =========================================================
   SEED DATA
========================================================= */

const seedStories = [
  {
    id: 1,
    title: 'ஆதிஒளியின் அதிசய மாணவன்',
    genre: 'Fantasy',
    cover:
      'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=800&q=80',
    description:
      'ஒரு சாதாரண மாணவனின் வாழ்க்கையில் நிகழும் அசாதாரணமான மாற்றங்களின் கதை.',
    episodes: [
      {
        number: 1,
        title: 'Episode 01',
        type: 'audio',
        src: '',
        available: true,
        accessType: 'free',
      },
      {
        number: 2,
        title: 'Episode 02',
        type: 'audio',
        src: '',
        available: false,
        accessType: 'free',
      },
      {
        number: 3,
        title: 'Episode 03',
        type: 'audio',
        src: '',
        available: false,
        accessType: 'premium',
      },
    ],
  },
  {
    id: 2,
    title: 'அழிவின் வாரிசு',
    genre: 'System',
    cover:
      'https://images.unsplash.com/photo-1534447677768-be436bb09401?auto=format&fit=crop&w=800&q=80',
    description:
      'அழிந்துபோன உலகில் உயிர்வாழ போராடும் ஒரு வாரிசின் கதை.',
    episodes: [
      {
        number: 1,
        title: 'Episode 01',
        type: 'audio',
        src: '',
        available: false,
        accessType: 'free',
      },
      {
        number: 2,
        title: 'Episode 02',
        type: 'audio',
        src: '',
        available: false,
        accessType: 'premium',
      },
    ],
  },
  {
    id: 3,
    title: 'நியதியின் கடைசி வாரிசு',
    genre: 'Adventure',
    cover:
      'https://images.unsplash.com/photo-1516339901601-2e1b62dc0c45?auto=format&fit=crop&w=800&q=80',
    description:
      'நியதியால் தேர்ந்தெடுக்கப்பட்ட கடைசி வாரிசின் பயணம்.',
    episodes: [
      {
        number: 1,
        title: 'Episode 01',
        type: 'audio',
        src: '',
        available: false,
        accessType: 'free',
      },
    ],
  },
  {
    id: 4,
    title: 'தர்ம வீரன்',
    genre: 'Action',
    cover:
      'https://images.unsplash.com/photo-1539650116574-75c0c6d73f6e?auto=format&fit=crop&w=800&q=80',
    description:
      'தர்மத்தை காப்பாற்ற போராடும் ஒரு வீரனின் கதை.',
    episodes: [
      {
        number: 1,
        title: 'Episode 01',
        type: 'audio',
        src: '',
        available: false,
        accessType: 'free',
      },
    ],
  },
]


const seedVideoStories = [
  {
    id: 101,
    title: 'தர்ம வீரன் - Video',
    category: 'Action',
    cover:
      'https://images.unsplash.com/photo-1539650116574-75c0c6d73f6e?auto=format&fit=crop&w=400&q=80',
    accessType: 'free',
    episodes: [
      {
        number: 1,
        title: 'Episode 01',
        type: 'video',
        src: '/video/episode-01.mp4',
        available: true,
        accessType: 'free',
      },
    ],
  },
]

const categories = [
  'All',
  'Fantasy',
  'Action',
  'Adventure',
  'Romance',
  'Mystery',
  'Thriller',
  'Sci-Fi',
  'Horror',
  'Comedy',
  'Drama',
  'Historical',
  'Mythology',
  'Crime',
  'Supernatural',
  'System',
  'Isekai',
  'Cultivation',
]

const bookCategories = [
  'All',
  'Tamil Stories',
  'Fantasy',
  'Romance',
  'Mystery',
  'Other',
]

const videoCategories = [
  'All',
  'Fantasy',
  'Action',
  'Adventure',
  'Romance',
]

const HOME_LANGUAGE_OPTIONS = [
  'All',
  'Tamil',
  'English',
  'Hindi',
  'Malayalam',
  'Telugu',
  'Kannada',
  'Bengali',
  'Marathi',
  'Gujarati',
  'Punjabi',
  'Urdu',
  'Odia',
  'Assamese',
  'Sanskrit',
  'Other',
]

const matchesLanguage = (item, selectedLanguage) =>
  selectedLanguage === 'All' ||
  String(item?.language || 'Tamil').trim().toLowerCase() === selectedLanguage.toLowerCase()

const STORY_DESCRIPTION_PREVIEW_LENGTH = 180

function StoryDescription({ description, storyId }) {
  const text = String(description || '')
  const [expanded, setExpanded] = useState(false)

  if (!text) return null

  const isLong = text.length > STORY_DESCRIPTION_PREVIEW_LENGTH
  const preview = isLong
    ? text.slice(0, STORY_DESCRIPTION_PREVIEW_LENGTH).trimEnd() + '…'
    : text

  return (
    <div className="story-description-block">
      <p
        id={storyId ? `story-description-${storyId}` : undefined}
        className={`story-card-description${expanded ? ' expanded' : ''}`}
      >
        {expanded || !isLong ? text : preview}
      </p>

      {isLong && (
        <button
          type="button"
          className="story-description-toggle"
          aria-expanded={expanded}
          aria-controls={storyId ? `story-description-${storyId}` : undefined}
          onClick={(event) => {
            event.stopPropagation()
            setExpanded((current) => !current)
          }}
        >
          {expanded ? 'Read Less' : 'Read More'}
        </button>
      )}
    </div>
  )
}

function LanguageFilter({ value, onChange, label = 'Language' }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return undefined

    const handleOutsideClick = (event) => {
      if (!ref.current?.contains(event.target)) setOpen(false)
    }

    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [open])

  return (
    <div className="language-filter" ref={ref}>
      <button
        type="button"
        className={`language-filter-button${open ? ' open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${value}`}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="language-filter-icon" aria-hidden="true">文</span>
        <span className="language-filter-copy">
          <small>{label}</small>
          <strong>{value}</strong>
        </span>
        <span className="language-filter-chevron" aria-hidden="true">⌄</span>
      </button>

      {open && (
        <div className="language-filter-menu" role="listbox" aria-label={`${label} options`}>
          {HOME_LANGUAGE_OPTIONS.map((language) => (
            <button
              key={language}
              type="button"
              role="option"
              aria-selected={value === language}
              className={`language-filter-option${value === language ? ' active' : ''}`}
              onClick={() => {
                onChange(language)
                setOpen(false)
              }}
            >
              <span>{language}</span>
              {value === language && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/* =========================================================
   LOCAL STORAGE
========================================================= */

const loadList = (key) => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

const saveList = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch { }
}
const isLegacyTestBook = (book) => {
  const file = String(book?.file || '').trim().toLowerCase()
  // Legacy test books were served from the old /books/ static seed path.
  // Production books use Telegram/streaming or Supabase Storage paths.
  return file.startsWith('/books/')
}


/* =========================================================
   HELPERS
========================================================= */

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms))

const clamp = (value, min, max) =>
  Math.max(min, Math.min(max, value))

const cleanSpeechText = (text) =>
  String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

const chunkTextForSpeech = (text, maxLength = 360) => {
  const cleaned = cleanSpeechText(text)
  if (!cleaned) return []

  const sentences =
    cleaned.match(/[^.!?。！？;:，,]+[.!?。！？;:，,]?/gu) || [cleaned]

  const chunks = []
  let current = ''

  for (const sentence of sentences) {
    const part = sentence.trim()
    if (!part) continue

    if (
      current &&
      current.length + part.length + 1 > maxLength
    ) {
      chunks.push(current.trim())
      current = part
    } else {
      current = current
        ? `${current} ${part}`
        : part
    }
  }

  if (current.trim()) {
    chunks.push(current.trim())
  }

  return chunks
}

/* =========================================================
   APP
========================================================= */

const TTS_SETTINGS_KEY = 'hj_tts_settings_v3'
const DEFAULT_TTS_SETTINGS = Object.freeze({
  tamilVoice: 'ta-IN-PallaviNeural',
  englishVoice: 'en-IN-NeerjaNeural',
})

const readTtsSettings = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(TTS_SETTINGS_KEY) || '{}')
    return {
      ...DEFAULT_TTS_SETTINGS,
      ...(saved && typeof saved === 'object' ? saved : {}),
    }
  } catch {
    return { ...DEFAULT_TTS_SETTINGS }
  }
}

const installEdgeTtsSpeechBridge = () => {
  if (
    typeof window === 'undefined' ||
    !window.speechSynthesis ||
    window.__hjEdgeTtsSpeechBridge
  ) return () => {}

  const synthesis = window.speechSynthesis
  const originalSpeak = synthesis.speak.bind(synthesis)
  const originalCancel = synthesis.cancel.bind(synthesis)
  const originalPause = synthesis.pause?.bind(synthesis)
  const originalResume = synthesis.resume?.bind(synthesis)

  const onTtsSpeed = (event) => {
    const value = Number(event?.detail)
    if (!Number.isFinite(value) || !activeAudio) return
    try {
      activeAudio.playbackRate = Math.max(0.65, Math.min(1.5, value))
    } catch {}
  }

  const onTtsVolume = (event) => {
    const value = Number(event?.detail)
    if (!Number.isFinite(value) || !activeAudio) return
    try {
      activeAudio.volume = Math.max(0, Math.min(1, value))
    } catch {}
  }

  window.addEventListener('hj-tts-speed', onTtsSpeed)
  window.addEventListener('hj-tts-volume', onTtsVolume)

  let activeAudio = null
  let run = 0
  let remoteTtsConfigured = null
  let remoteTtsConfigurationPromise = null
  const cache = new Map()

  const hasRemoteTtsProvider = async () => {
    if (remoteTtsConfigured !== null) return remoteTtsConfigured
    if (!remoteTtsConfigurationPromise) {
      remoteTtsConfigurationPromise = fetch('/health', { headers: { Accept: 'application/json' }, cache: 'no-store' })
        .then(async (response) => {
          if (!response.ok) return false
          const health = await response.json()
          return health?.ttsConfigured === true
        })
        .catch(() => false)
        .then((configured) => {
          remoteTtsConfigured = configured
          return configured
        })
    }
    return remoteTtsConfigurationPromise
  }

  const isTamil = (text) => /[\u0B80-\u0BFF]/u.test(String(text || ''))

  const getAudio = async (utterance) => {
    const text = String(utterance?.text || '').trim()
    if (!text) throw new Error('TTS text is empty')
    if (!(await hasRemoteTtsProvider())) {
      throw Object.assign(new Error('Cloud TTS provider is not configured; using the device voice.'), {
        code: 'TTS_DEVICE_VOICE_FALLBACK',
      })
    }

    const settings = readTtsSettings()
    const voice = isTamil(text)
      ? String(settings.tamilVoice || DEFAULT_TTS_SETTINGS.tamilVoice)
      : String(settings.englishVoice || DEFAULT_TTS_SETTINGS.englishVoice)

    const rate = Math.max(0.5, Math.min(2, Number(utterance.rate) || 1))
    const pitch = Number(utterance.pitch) || 0
    const endpoint = String(import.meta.env.VITE_TTS_API_URL || '/api/tts')
    const key = JSON.stringify([endpoint, text, voice, rate, pitch])

    if (cache.has(key)) return cache.get(key)

    const requestAudio = async () => {
      let lastError = null

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, voice, rate, pitch, provider: 'auto', speaker: 'ratan', pace: isTamil(text) ? Math.min(Math.max(rate * 0.92, 0.65), 1.35) : rate, language_code: isTamil(text) ? 'ta-IN' : 'en-IN', temperature: 0.6 }),
          })

          if (!response.ok) {
            let detail = ''
            try {
              const payload = await response.json()
              detail = payload?.detail || payload?.error || ''
            } catch {}
            throw new Error(detail || ('Edge TTS ' + response.status))
          }

          return await response.blob()
        } catch (error) {
          lastError = error
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 700))
          }
        }
      }

      throw lastError || new Error('Microsoft Edge Neural TTS request failed')
    }

    const promise = requestAudio()

    cache.set(key, promise)

    if (cache.size > 24) {
      const oldestKey = cache.keys().next().value
      if (oldestKey && oldestKey !== key) cache.delete(oldestKey)
    }

    try {
      return await promise
    } catch (error) {
      cache.delete(key)
      throw error
    }
  }

  const stopAudio = () => {
    run += 1
    if (activeAudio) {
      try { activeAudio.pause() } catch {}
      try { activeAudio.currentTime = 0 } catch {}
      try { activeAudio.removeAttribute('src') } catch {}
      try { activeAudio.load() } catch {}
      activeAudio = null
    }
    window.__hjEdgeTtsActiveAudio = false
    window.__hjEdgeTtsAudioElement = null
    window.__hjEdgeTtsPaused = false
    window.__hjEdgeTtsPending = false
    window.__hjNativeSpeaking = false
  }

  synthesis.speak = (utterance) => {
    const text = String(utterance?.text || '').trim()
    if (!text) return

    const token = ++run
    window.__hjEdgeTtsPending = true
    window.__hjEdgeTtsPaused = false

    getAudio(utterance).then((blob) => {
      if (token !== run) return

      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      audio.preload = 'auto'
      activeAudio = audio
      window.__hjEdgeTtsAudioElement = audio
      window.__hjEdgeTtsPending = false
      window.__hjEdgeTtsActiveAudio = true

      audio.volume = Number.isFinite(utterance.volume) ? utterance.volume : 1
      audio.playbackRate = Math.max(0.65, Math.min(1.5, Number(utterance.rate) || 1))

      try { utterance.onstart?.(new Event('start')) } catch {}

      let lastBoundaryAt = 0
      audio.ontimeupdate = () => {
        if (token !== run) return
        const now = performance.now()
        if (now - lastBoundaryAt < 90) return
        lastBoundaryAt = now

        const duration = Number(audio.duration)
        const current = Number(audio.currentTime)
        if (Number.isFinite(duration) && duration > 0 && Number.isFinite(current)) {
          const ratio = Math.max(0, Math.min(1, current / duration))
          const charIndex = Math.floor(ratio * String(utterance.text || '').length)
          try {
            utterance.onboundary?.({
              type: 'boundary',
              name: 'word',
              charIndex,
              elapsedTime: current * 1000,
            })
          } catch {}
        }
      }

      audio.onended = () => {
        if (token !== run) return
        activeAudio = null
        window.__hjEdgeTtsAudioElement = null
        window.__hjEdgeTtsActiveAudio = false
        window.__hjEdgeTtsPending = false
        URL.revokeObjectURL(url)
        try { utterance.onend?.(new Event('end')) } catch {}
      }

      audio.onerror = () => {
        if (token !== run) return
        activeAudio = null
        window.__hjEdgeTtsAudioElement = null
        window.__hjEdgeTtsActiveAudio = false
        window.__hjEdgeTtsPending = false
        URL.revokeObjectURL(url)
        try {
          utterance.onerror?.({
            type: 'error',
            error: 'audio-failed',
            message: 'Microsoft Edge Neural TTS audio playback failed',
          })
        } catch {}
      }

      audio.play().catch(() => {
        if (token !== run) return
        audio.onerror?.()
      })
    }).catch((error) => {
      if (token !== run) return

      window.__hjEdgeTtsAudioElement = null
      window.__hjEdgeTtsActiveAudio = false
      window.__hjEdgeTtsPending = false
      window.__hjNativeSpeaking = false

      // Final local fallback: let the browser's installed Tamil/English
      // voice finish this chunk instead of skipping it when online TTS is
      // temporarily unavailable.
      try {
        originalSpeak(utterance)
      } catch {
        try {
          utterance.onerror?.({
            type: 'error',
            error: 'tts-failed',
            message: error?.message || 'Online TTS and native browser TTS both failed',
          })
        } catch {}
      }
    })
  }

  synthesis.cancel = () => {
    stopAudio()
    try { originalCancel() } catch {}
  }

  synthesis.pause = () => {
    if (activeAudio) {
      try { activeAudio.pause() } catch {}
      window.__hjEdgeTtsPaused = true
    }
    try { originalPause?.() } catch {}
  }

  synthesis.resume = () => {
    if (activeAudio) {
      try { activeAudio.play() } catch {}
      window.__hjEdgeTtsPaused = false
    }
    try { originalResume?.() } catch {}
  }

  window.__hjEdgeTtsSpeechBridge = true

  return () => {
    stopAudio()
    try { synthesis.speak = originalSpeak } catch {}
    try { synthesis.cancel = originalCancel } catch {}
    try { if (originalPause) synthesis.pause = originalPause } catch {}
    try { if (originalResume) synthesis.resume = originalResume } catch {}
    cache.clear()
    window.removeEventListener('hj-tts-speed', onTtsSpeed)
    window.removeEventListener('hj-tts-volume', onTtsVolume)
    delete window.__hjEdgeTtsSpeechBridge
  }
}

function VipAccessCountdown({ hasVipAccess, vipAccessExpiresAt, contentGrants, contentType, storyId, episodeNumber }) {
  const [now, setNow] = useState(() => Date.now())
  const access = getVipAccessCountdown({ hasVipAccess, vipAccessExpiresAt, contentGrants, contentType, storyId, episodeNumber, nowMs: now })

  useEffect(() => {
    if (access?.kind !== 'timed') return undefined
    const timer = window.setInterval(() => {
      const nextNow = Date.now()
      setNow(nextNow)
      if (nextNow >= access.expiresAt) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [access?.kind, access?.expiresAt])

  if (!access) return null
  const remaining = access.kind === 'lifetime' ? 'LIFETIME' : formatUnlockTimeRemaining(access.expiresAt, now)
  if (!remaining) return null

  return <small className="episode-unlock-countdown vip-access-countdown" aria-live="off">👑 VIP ACCESS · {remaining === 'LIFETIME' ? remaining : `${remaining} remaining`}</small>
}

function EpisodeUnlockCountdown({ adsKey }) {
  const [now, setNow] = useState(() => Date.now())
  const storedExpiry = getActiveUnlockExpiry(adsKey)

  useEffect(() => {
    if (!storedExpiry) return undefined
    const timer = window.setInterval(() => {
      const nextNow = Date.now()
      setNow(nextNow)
      if (nextNow >= storedExpiry) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [storedExpiry])

  const expiresAt = getActiveUnlockExpiry(adsKey, now)
  const remaining = formatUnlockTimeRemaining(expiresAt, now)
  if (!remaining) return null

  return (
    <small className="episode-unlock-countdown" aria-live="off">
      🔓 UNLOCKED · {remaining} remaining
    </small>
  )
}

export function App() {
  /* =======================================================
     MEDIA
  ======================================================= */

  const audioRef = useRef(null)
  const videoRef = useRef(null)
  const mediaListenerSessionRef = useRef(null)
  const mediaListenerHeartbeatRef = useRef(null)
  const mediaListenerStartRunRef = useRef(0)
  const anonymousListenerIdRef = useRef(null)

  /* =======================================================
     READER
  ======================================================= */

  const readerContainerRef = useRef(null)
  const readerBodyRef = useRef(null)
  const readerPositionRestoredRef = useRef(false)
  const readerMediaSessionRunRef = useRef(0)
  const teardownReaderRef = useRef(() => {})

  const epubContainerRef = useRef(null)
  const epubBookRef = useRef(null)
  const epubRenditionRef = useRef(null)
  const epubLocationsPromiseRef = useRef(null)

  const readerObjectUrlRef = useRef(null)

  const pdfDocumentRef = useRef(null)

  /* =======================================================
     EPUB NAVIGATION
  ======================================================= */

  const [epubToc, setEpubToc] = useState([])
  const [epubCurrentHref, setEpubCurrentHref] = useState('')

  /* =======================================================
     PDF NAVIGATION
  ======================================================= */

  const [pdfOutline, setPdfOutline] = useState([])

  /* =======================================================
     READ ALOUD
  ======================================================= */

  const speechUtteranceRef = useRef(null)
  const speechChunksRef = useRef([])
  const speechChunkIndexRef = useRef(0)
  const speechChunkRetryRef = useRef(0)
  const speechRunRef = useRef(0)
  const speechVoiceRef = useRef(null)

  const pendingAutoReadRef = useRef(false)
  const readAloudRef = useRef(() => { })

  const sleepTimerRef = useRef(null)

  useEffect(() => {
    if (!('speechSynthesis' in window)) return undefined
    const chooseVoice = () => {
      const voices = window.speechSynthesis.getVoices() || []
      const tamilVoices = voices.filter((voice) => /^(ta)(?:[-_]|$)/i.test(String(voice.lang || '')))
      const tamilIndia = tamilVoices.find((voice) => /^(ta)(?:[-_]IN)/i.test(String(voice.lang || '')))
      speechVoiceRef.current = tamilIndia || tamilVoices.find((voice) => voice.localService) || tamilVoices[0] || null
    }
    chooseVoice()
    window.speechSynthesis.addEventListener?.('voiceschanged', chooseVoice)
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', chooseVoice)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    return installEdgeTtsSpeechBridge()
  }, [])



  /* =======================================================
     UI / WATERMARK
  ======================================================= */

  const particleCanvasRef = useRef(null)

  const mouseRef = useRef({
    x: -1000,
    y: -1000,
    lastX: -1000,
    lastY: -1000,
    moving: false,
  })

  /* =======================================================
     GENERAL
  ======================================================= */

  const [initialRouteSnapshot] = useState(() => readAppRouteSnapshot())
  const routeRestoreAttemptedRef = useRef(false)
  const pendingRouteScrollRef = useRef(null)
  const [routeRestoreReady, setRouteRestoreReady] = useState(false)
  const [page, setPage] = useState(() => initialRouteSnapshot?.page || 'home')
  const screenForPage = (nextPage = page) => {
    if (nextPage === 'home') return 'home'
    if (nextPage === 'books') return 'books'
    if (nextPage === 'videos') return 'videos'
    if (nextPage === 'vip') return 'vip'
    if (nextPage === 'library') return 'library'
    if (nextPage === 'account') return 'account'
    if (nextPage === 'account-settings') return 'account-settings'
    if (nextPage === 'story') return 'story-details'
    if (nextPage === 'book-details') return 'book-details'
    if (nextPage === 'video-details') return 'video-details'
    return 'home'
  }

  const replaceAppHistory = (screen, extras = {}) => {
    if (typeof window === 'undefined') return
    window.history.replaceState(
      { ...(window.history.state || {}), hjGroupsNav: true, hjGroupsScreen: screen, ...extras },
      '',
      window.location.href
    )
  }

  const pushAppHistory = (screen, extras = {}) => {
    if (typeof window === 'undefined') return
    const currentScreen = window.history.state?.hjGroupsScreen
    if (currentScreen === screen && window.history.state?.hjGroupsNav) return
    window.history.pushState(
      { ...(window.history.state || {}), hjGroupsNav: true, hjGroupsScreen: screen, ...extras },
      '',
      window.location.href
    )
  }

  const goBackApp = (expectedScreen, fallback) => {
    if (
      typeof window !== 'undefined' &&
      window.history.state?.hjGroupsScreen === expectedScreen &&
      window.history.state?.hjGroupsNav &&
      window.history.length > 1
    ) {
      window.history.back()
      return true
    }
    fallback?.()
    return false
  }

  const [selectedStory, setSelectedStory] =
    useState(null)

  const [storyEpisodeRangeStart, setStoryEpisodeRangeStart] = useState(0)
  const [storyEpisodeVisibleEnd, setStoryEpisodeVisibleEnd] = useState(50)

  const [selectedBook, setSelectedBook] =
    useState(null)

  const [selectedVideo, setSelectedVideo] =
    useState(null)

  /*
    Remembers which page the user was on before
    opening Book Details / Video Details, so the
    "Back" buttons return there instead of Home.
  */
  const [preDetailsPage, setPreDetailsPage] =
    useState('home')

  const [activeCategory, setActiveCategory] =
    useState('All')

  /* =======================================================
     MEDIA PLAYER
  ======================================================= */

  const [currentStory, setCurrentStory] =
    useState(null)

  const [currentEpisode, setCurrentEpisode] =
    useState(null)

  const [currentMediaSrc, setCurrentMediaSrc] = useState('')
  const analyticsCurrentMediaRef = useRef(null)
  const analyticsPlaybackSessionRef = useRef(null)
  const analyticsPlaybackSessionCounterRef = useRef(0)
  const analyticsActiveMediaKeyRef = useRef(null)
  const mediaResolveRunRef = useRef(0)
  const nextTrackResolveRunRef = useRef(0)
  const mediaTicketDiagnosticRef = useRef(null)
  const mediaLoadTimerRef = useRef(null)
  const playerSessionRestoreAttemptedRef = useRef(false)
  const lastPlayerSessionPersistSecondRef = useRef(-1)
  const mediaPauseStartedAtRef = useRef(0)
  const mediaRecoveryRef = useRef({ source: '', attempts: 0, episodeKey: '', previouslyPlayable: false })
  // Shared intent marker: in-page and notification Pause are explicit user pauses.
  const mediaUserPausedRef = useRef(false)
  // Keep Android's media notification alive only while an accessible audio next-track is resolving.
  const mediaSessionTransitionRef = useRef(false)
  const pendingMediaStartRef = useRef(null)

  const [activePlayerKind, setActivePlayerKind] =
    useState(null)

  const [playerOpen, setPlayerOpen] =
    useState(false)

  const [fullPlayer, setFullPlayer] =
    useState(false)

  const [playerLocked, setPlayerLocked] =
    useState(false)

  const [isPlaying, setIsPlaying] =
    useState(false)

  const [currentTime, setCurrentTime] =
    useState(0)

  const [duration, setDuration] =
    useState(0)

  const [volume, setVolume] =
    useState(1)

  const [speed, setSpeed] =
    useState(1)

  // Read Aloud speed is intentionally independent from audio/video playback speed.
  // TTS settings update the utterance/bridge directly and must not overwrite this state.

  const [sleepMinutes, setSleepMinutes] =
    useState(0)

  const [mediaLoadingNotice, setMediaLoadingNotice] = useState('')
  const mediaLoadingNoticeTimerRef = useRef(null)

  const clearMediaLoadingNotice = () => {
    if (mediaLoadingNoticeTimerRef.current) {
      window.clearTimeout(mediaLoadingNoticeTimerRef.current)
      mediaLoadingNoticeTimerRef.current = null
    }
    setMediaLoadingNotice('')
  }

  const showMediaLoadingNotice = (message, escalation = null) => {
    if (mediaLoadingNoticeTimerRef.current) {
      window.clearTimeout(mediaLoadingNoticeTimerRef.current)
      mediaLoadingNoticeTimerRef.current = null
    }
    setMediaLoadingNotice(String(message || ''))
    if (escalation?.persistent) return
    if (!escalation?.message) {
      const timerId = window.setTimeout(() => {
        if (mediaLoadingNoticeTimerRef.current !== timerId) return
        mediaLoadingNoticeTimerRef.current = null
        setMediaLoadingNotice('')
      }, 20000)
      mediaLoadingNoticeTimerRef.current = timerId
      return
    }

    // Keep the first, reassuring message visible briefly. If the source is
    // still unresolved, replace it with a clear wait state instead of letting
    // the toast silently disappear. The final state is deliberately persistent
    // until media readiness or a real media error clears/replaces it.
    const firstTimerId = window.setTimeout(() => {
      if (mediaLoadingNoticeTimerRef.current !== firstTimerId) return
      setMediaLoadingNotice(String(escalation.message))
      const finalTimerId = window.setTimeout(() => {
        if (mediaLoadingNoticeTimerRef.current !== finalTimerId) return
        mediaLoadingNoticeTimerRef.current = null
        escalation.onTimeout?.()
        setMediaLoadingNotice(String(
          escalation.timeoutMessage ||
          'Playback is taking longer than expected. Please send a playback report so we can investigate.'
        ))
      }, Math.max(1000, Number(escalation.waitMs) || 30000))
      mediaLoadingNoticeTimerRef.current = finalTimerId
    }, Math.max(1000, Number(escalation.afterMs) || 20000))
    mediaLoadingNoticeTimerRef.current = firstTimerId
  }

  useEffect(() => {
    return () => {
      if (mediaLoadingNoticeTimerRef.current) {
        window.clearTimeout(mediaLoadingNoticeTimerRef.current)
      }
    }
  }, [])

  /* =======================================================
     AUTH
  ======================================================= */

  const [loginOpen, setLoginOpen] =
    useState(false)

  const [user, setUser] =
    useState(null)
  const [supportTelegramUrl, setSupportTelegramUrl] = useState('')

  const [purchasedStoryIds, setPurchasedStoryIds] = useState(new Set())
  const [hasVipAccess, setHasVipAccess] = useState(false)
  const [vipAccessExpiresAt, setVipAccessExpiresAt] = useState(null)
  const [temporaryContentGrants, setTemporaryContentGrants] = useState([])
  const [contentAccessSettings, setContentAccessSettings] = useState(() => loadCachedContentAccessSettings())
  const [accountSettings, setAccountSettings] = useState(DEFAULT_ACCOUNT_SETTINGS)
  const [accountSettingsReadyFor, setAccountSettingsReadyFor] = useState('')
  const accountSettingsSaveTimerRef = useRef(null)
  const [passwordRecoveryOpen, setPasswordRecoveryOpen] = useState(() => {
    if (typeof window === 'undefined') return false
    const callback = getAuthRecoveryParams(window.location)
    return callback.isResetPath || callback.isRecoveryFlow
  })
  const [passwordRecoveryStatus, setPasswordRecoveryStatus] = useState(() => {
    if (typeof window === 'undefined') return 'idle'
    const callback = getAuthRecoveryParams(window.location)
    return callback.isResetPath || callback.isRecoveryFlow ? 'processing' : 'idle'
  })
  const [recoveryPassword, setRecoveryPassword] = useState('')
  const [recoveryPasswordConfirm, setRecoveryPasswordConfirm] = useState('')
  const [recoveryEmail, setRecoveryEmail] = useState('')
  const [recoverySaving, setRecoverySaving] = useState(false)
  const [recoveryRequestSaving, setRecoveryRequestSaving] = useState(false)
  const [recoveryError, setRecoveryError] = useState('')
  const [recoveryMessage, setRecoveryMessage] = useState('')

  const loggedIn = !!user
  useEffect(() => {
    if (!user?.id) getAnalyticsSessionId()
  }, [user?.id])


  const isAdmin =
    loggedIn &&
    user?.app_metadata?.role === 'admin'

  const isVIP = isAdmin

  useEffect(() => {
    let mounted = true

    const loadContentAccessSettings = async () => {
      try {
        const { data, error } = await supabase
          .from('content_access_settings')
          .select('audio_free_episodes, video_free_episodes, book_free_pages, ad_unlock_duration_minutes')
          .eq('id', 'default')
          .maybeSingle()

        if (error) {
          console.warn('Content access settings load failed:', error.message)
          return
        }

        if (!mounted || !data) return
        const next = normalizeContentAccessSettings({
          freeAudioEpisodes: data.audio_free_episodes,
          freeVideoEpisodes: data.video_free_episodes,
          freeBookPages: data.book_free_pages,
          adUnlockDurationMinutes: data.ad_unlock_duration_minutes,
        })
        setContentAccessSettings(next)
        try {
          localStorage.setItem(CONTENT_ACCESS_SETTINGS_KEY, JSON.stringify(next))
        } catch {}
      } catch (error) {
        console.warn('Content access settings unavailable:', error)
      }
    }

    loadContentAccessSettings()
    return () => { mounted = false }
  }, [])

  /* =======================================================
     ADS
  ======================================================= */

  const [unlockedAds, setUnlockedAds] =
    useState(() => loadUnlockedAds())

  const [shortenerReturnError, setShortenerReturnError] = useState('')

  const [adModalOpen, setAdModalOpen] =
    useState(false)

  const [adUnlockPreview, setAdUnlockPreview] = useState(null)

  const [adProviderOptions, setAdProviderOptions] = useState([])

  const [paymentTarget, setPaymentTarget] = useState(null)

  const pendingUnlockRef = useRef(null)

  const cacheServerAdUnlock = (unlock) => {
    const expiresAt = unlock?.expires_at || unlock?.expiresAt
    const exactExpiry = new Date(expiresAt || '').getTime()
    if (!Number.isFinite(exactExpiry) || exactExpiry <= Date.now()) return

    if (unlock?.content_type === 'book' && unlock?.content_id != null) {
      saveUnlockedAdUntil(adsKeyFor('book', unlock.content_id), exactExpiry)
      return
    }

    const storyId = unlock?.storyId ?? unlock?.story_id ?? null
    if (storyId == null || unlock?.content_type == null) return

    const kind = unlock.content_type === 'video' ? 'video-episode' : 'episode'
    const episodeNumbers = Array.isArray(unlock.episodeNumbers) && unlock.episodeNumbers.length
      ? unlock.episodeNumbers
      : (unlock.episodeNumber != null ? [unlock.episodeNumber] : [])

    for (const episodeNumber of episodeNumbers) {
      const numericEpisode = Number(episodeNumber)
      if (!Number.isInteger(numericEpisode) || numericEpisode < 1) continue
      saveUnlockedAdUntil(
        adsKeyFor(kind, storyId, numericEpisode),
        exactExpiry
      )
    }
  }

  useEffect(() => {
    if (!user?.id) return undefined
    let mounted = true

    const loadServerAdUnlocks = async () => {
      try {
        const { data: { session } = {} } = await supabase.auth.getSession()
        if (!session?.access_token) return

        const headers = { Authorization: 'Bearer ' + session.access_token }
        const [shortenerResponse, adsResponse] = await Promise.all([
          fetch('/api/shortener/entitlements', { method: 'GET', credentials: 'include', headers, cache: 'no-store' }),
          fetch('/api/ads/entitlements', { method: 'GET', credentials: 'include', headers, cache: 'no-store' }),
        ])

        if (shortenerResponse.ok) {
          const payload = await shortenerResponse.json()
          for (const unlock of Array.isArray(payload?.unlocks) ? payload.unlocks : []) cacheServerAdUnlock(unlock)
        }
        if (adsResponse.ok) {
          const payload = await adsResponse.json()
          for (const unlock of Array.isArray(payload?.unlocks) ? payload.unlocks : []) cacheServerAdUnlock(unlock)
        }

        if (mounted) setUnlockedAds(loadUnlockedAds())
      } catch (error) {
        console.warn('Temporary unlock sync failed:', error)
      }
    }

    loadServerAdUnlocks()
    return () => { mounted = false }
  }, [user?.id])

  useEffect(() => {
    const returnUrl = new URL(window.location.href)
    if (returnUrl.searchParams.get('shortener_return') !== '1') return undefined
    if (!user?.id) {
      setShortenerReturnError('Shortener task returned. Sign in to the same account to finish unlocking this episode.')
      return undefined
    }
    setShortenerReturnError('Finishing your shortener unlock…')
    const clearShortenerReturnMarker = () => {
      const currentUrl = new URL(window.location.href)
      if (currentUrl.searchParams.get('shortener_return') !== '1') return
      currentUrl.searchParams.delete('shortener_return')
      window.history.replaceState(
        window.history.state,
        '',
        currentUrl.pathname + currentUrl.search + currentUrl.hash
      )
    }
    let mounted = true

    const completeReturnedUnlock = async () => {
      try {
        const { data: { session } = {} } = await supabase.auth.getSession()
        if (!session?.access_token) {
          if (mounted) setShortenerReturnError('Your sign-in session is not ready. Tap Retry to finish the unlock; do not repeat the shortener task yet.')
          return
        }

        const response = await fetch('/api/shortener/complete', {
          method: 'POST',
          credentials: 'include',
          headers: { Authorization: 'Bearer ' + session.access_token },
          cache: 'no-store',
        })

        // This effect runs only when shortener_return=1 is present. A 204
        // therefore means the one-time return cookie was missing; keep the
        // marker and surface the failure instead of silently treating it as done.
        if (response.status === 204) {
          if (mounted) setShortenerReturnError('The provider returned, but the unlock confirmation cookie was missing. The episode is not confirmed unlocked. Do not repeat the shortener task; contact support with this message.')
          return
        }
        if (!response.ok) {
          let detail = ''
          try { detail = (await response.json())?.error || '' } catch {}
          if (mounted) setShortenerReturnError(detail ? `Unlock could not be completed: ${detail}` : `Unlock could not be completed (HTTP ${response.status}). Tap Retry; do not repeat the provider task yet.`)
          return
        }
        const payload = await response.json()
        if (!payload?.ok || !payload.expiresAt) {
          if (mounted) setShortenerReturnError('The provider returned, but the server did not confirm the unlock. Tap Retry before starting another shortener task.')
          return
        }
        clearShortenerReturnMarker()
        if (mounted) setShortenerReturnError('')

        if (payload?.source === 'shortener_unlock' || payload?.reusedExisting === false) {
          void trackUserActivity('shortener_unlock_completed', {
          story_id: payload?.storyId ?? null,
          episode_id: payload?.contentType === 'audio' ? payload?.contentId ?? null : null,
          video_episode_id: payload?.contentType === 'video' ? payload?.contentId ?? null : null,
          book_id: payload?.contentType === 'book' ? payload?.contentId ?? null : null,
          access_type: 'ads',
          metadata: { provider: payload?.provider || 'shortener', source: 'shortener_completion' },
          }, `shortener-complete:${payload?.contentType}:${payload?.contentId}:${payload?.expiresAt}`)
        }

        cacheServerAdUnlock({
          content_type: payload.contentType,
          content_id: payload.contentId,
          expiresAt: payload.expiresAt,
          storyId: payload.storyId,
          episodeNumber: payload.episodeNumber,
          episodeNumbers: payload.episodeNumbers,
        })

        if (mounted) {
          setUnlockedAds(loadUnlockedAds())
          const totalMinutes = Math.max(1, Math.ceil(
            (new Date(payload.expiresAt).getTime() - Date.now()) / 60000
          ))
          const durationLabel = totalMinutes >= 60
            ? (totalMinutes % 60 === 0
              ? `${Math.floor(totalMinutes / 60)} hours`
              : `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`)
            : `${totalMinutes} minutes`
          const rangeLabel = payload.unlockStartEpisode != null && payload.unlockEndEpisode != null
            ? ` Episodes ${payload.unlockStartEpisode}–${payload.unlockEndEpisode}${payload.episodeNumbers?.length ? ` (${payload.episodeNumbers.length} existing episodes)` : ''}`
            : ''
          window.alert(`✓ Shortener unlock complete.${rangeLabel} Available for ${durationLabel}.`)
        }
      } catch (error) {
        console.warn('Temporary ad unlock completion failed:', error)
        if (mounted) setShortenerReturnError('Network or server error while completing the unlock. Tap Retry; do not repeat the shortener task yet.')
      }
    }

    completeReturnedUnlock()
    return () => { mounted = false }
  }, [user?.id])

  /* =======================================================
     SEARCH
  ======================================================= */

  const [searchOpen, setSearchOpen] =
    useState(false)

  const [searchText, setSearchText] =
    useState('')

  /* =======================================================
     LIBRARY
  ======================================================= */

  const [library, setLibrary] =
    useState(() =>
      loadList('hj_user_library')
    )

  const [bookLibrary, setBookLibrary] =
    useState(() =>
      loadList('hj_user_book_library')
    )

  const [libraryMessage, setLibraryMessage] =
    useState('')

  const [libraryTab, setLibraryTab] = useState('audio')
  const webPushRouteHandledRef = useRef('')

  useEffect(() => {
    if (!user?.id || !Array.isArray(library) || !library.length) return
    for (const story of library) {
      if (story?.id != null) void syncStoryLibrary(story.id, true)
    }
  }, [user?.id, library])

  /* =======================================================
     MODALS
  ======================================================= */

  const [booksModalOpen, setBooksModalOpen] =
    useState(false)

  const [videoModalOpen, setVideoModalOpen] =
    useState(false)

  const [bookCategory, setBookCategory] =
    useState('All')

  const [videoCategory, setVideoCategory] =
    useState('All')

  const [audioLanguageFilter, setAudioLanguageFilter] =
    useState('All')

  const [bookLanguageFilter, setBookLanguageFilter] =
    useState('All')

  const [videoLanguageFilter, setVideoLanguageFilter] =
    useState('All')

  const [featuredIndex, setFeaturedIndex] =
    useState(0)

  /* =======================================================
     ADMIN CONTENT
  ======================================================= */

  const [adminStories, setAdminStories] =
    useState(() => {
      const list = loadList('hj_admin_stories')
      const blockedTitles = new Set(['கி.பி2500', 'Cult'])
      const filtered = list.filter((story) => !blockedTitles.has(String(story?.title || '').trim()))
      if (filtered.length !== list.length) {
        saveList('hj_admin_stories', filtered)
      }
      return filtered
    })

  const [adminBooks, setAdminBooks] =
    useState(() => {
      const list = loadList('hj_admin_books')
      const cleaned = list.filter((book) => !isLegacyTestBook(book))
      if (cleaned.length !== list.length) saveList('hj_admin_books', cleaned)
      return cleaned
    })

  const [adminVideos, setAdminVideos] =
    useState(() =>
      loadList('hj_admin_videos')
    )

  const [adminOpen, setAdminOpen] =
    useState(false)

  const adminHistoryEntryRef = useRef(false)


  useEffect(() => {
    if (!adminOpen) return undefined

    if (!adminHistoryEntryRef.current) {
      window.history.pushState(
        { ...(window.history.state || {}), hjAdminOpen: true },
        '',
        window.location.href
      )
      adminHistoryEntryRef.current = true
    }

    const handleAdminHistoryBack = () => {
      adminHistoryEntryRef.current = false
      setAdminOpen(false)
    }

    window.addEventListener('popstate', handleAdminHistoryBack)
    return () => window.removeEventListener('popstate', handleAdminHistoryBack)
  }, [adminOpen])

  const closeAdminPanel = () => {
    if (adminHistoryEntryRef.current) {
      window.history.back()
      return
    }
    setAdminOpen(false)
  }

  /* =======================================================
     READER STATE
  ======================================================= */

  const [readerOpen, setReaderOpen] =
    useState(false)

  const [readerType, setReaderType] =
    useState(null)

  const [readerFile, setReaderFile] =
    useState(null)

  const [readerFilePath, setReaderFilePath] =
    useState('')

  const [readerResolvedFile, setReaderResolvedFile] =
    useState(null)

  const [readerBook, setReaderBook] =
    useState(null)

  const [readerPreviewOnly, setReaderPreviewOnly] =
    useState(false)

  const [readerError, setReaderError] =
    useState('')

  const [readerLoading, setReaderLoading] =
    useState(false)

  const [pdfPages, setPdfPages] =
    useState(0)

  const BOOK_FREE_PAGES = Number(contentAccessSettings.freeBookPages) || 0

  const pendingFullBookTargetRef = useRef(null)
  const pendingFullBookActionRef = useRef(null)

  const getBookAccessKey = (book) =>
    book ? adsKeyFor('book', book.id) : undefined

  const canReadBookPage = useCallback((pageNumber, book = readerBook) => {
    if (!book) return false
    if (
      readerPreviewOnly &&
      isBookPreviewPageFree(pageNumber, book, contentAccessSettings)
    ) {
      return true
    }
    return canAccess(book, {
      isAdmin,
      loggedIn,
      unlockedAds,
      adsKey: adsKeyFor('book', book.id),
      purchasedStoryIds,
      storyId: book.id,
      hasVipAccess,
      temporaryContentGrants,
      contentType: 'book',
    })
  }, [readerBook, isAdmin, loggedIn, unlockedAds, purchasedStoryIds, hasVipAccess, temporaryContentGrants, contentAccessSettings, readerPreviewOnly])

  const [readerPageTurn, setReaderPageTurn] =
    useState('')

  const [readAloudWord, setReadAloudWord] =
    useState('')

  const [pdfPage, setPdfPage] =
    useState(1)
  const analyticsReaderPageRef = useRef(null)
  const analyticsReaderSessionRef = useRef(null)
  const analyticsReaderSessionCounterRef = useRef(0)

  const [pdfInputPage, setPdfInputPage] =
    useState('')
  const [pdfPageInputFocused, setPdfPageInputFocused] =
    useState(false)

  const [pdfScale, setPdfScale] =
    useState(1)

  const [epubPage, setEpubPage] =
    useState(1)

  const [epubInputPage, setEpubInputPage] =
    useState('')
  const [epubPageInputFocused, setEpubPageInputFocused] =
    useState(false)

  const [epubPages, setEpubPages] =
    useState(0)

  const [epubFontScale, setEpubFontScale] =
    useState(100)

  const [epubReady, setEpubReady] =
    useState(false)

  /*
    True once book.locations.generate() has
    finished, meaning epubPages reflects the real
    whole-book page count rather than the current
    chapter's local page count.
  */
  const [epubLocationsReady, setEpubLocationsReady] =
    useState(false)

  const [readerFullscreen, setReaderFullscreen] =
    useState(false)

  const [ttsPlayerMinimized, setTtsPlayerMinimized] =
    useState(false)

  const [readerLocked, setReaderLocked] =
    useState(false)

  const [ttsSettingsOpen, setTtsSettingsOpen] =
    useState(false)

  const [ttsSettings, setTtsSettings] =
    useState(() => readTtsSettings())

  const [readerTheme, setReaderTheme] = useState('dark')

  /* =======================================================
     CHAPTER MENU
  ======================================================= */

  const [chapterPanelOpen, setChapterPanelOpen] =
    useState(false)

  /* =======================================================
     READ ALOUD STATE
  ======================================================= */

  const [isReading, setIsReading] =
    useState(false)

  const [readAloudProgress, setReadAloudProgress] =
    useState(0)

  const [readAloudLabel, setReadAloudLabel] =
    useState('')

  /* =======================================================
     READER POSITION PERSISTENCE
  ======================================================= */

  useEffect(() => {
    if (!readerOpen || !readerBook) return
    const key = getReaderPositionKey(readerBook)
    if (!key) return

    if (!accountSettings.readerRememberPosition) {
      try {
        localStorage.removeItem(key)
      } catch {}
      readerPositionRestoredRef.current = true
      return
    }

    if (readerPositionRestoredRef.current) return

    if (readerType === 'pdf' && pdfPages > 0) {
      try {
        const saved = Number.parseInt(localStorage.getItem(key) || '1', 10)
        const requested = clamp(Number.isFinite(saved) ? saved : 1, 1, pdfPages)
        const target = canReadBookPage(requested)
          ? requested
          : Math.min(BOOK_FREE_PAGES, pdfPages)
        setPdfPage(target)
      } catch {
        setPdfPage(1)
      }
      readerPositionRestoredRef.current = true
      return
    }

    if (
      readerType === 'epub' &&
      epubReady &&
      epubLocationsReady &&
      epubPages > 0 &&
      epubRenditionRef.current &&
      epubBookRef.current
    ) {
      try {
        const saved = Number.parseInt(localStorage.getItem(key) || '1', 10)
        const requested = clamp(Number.isFinite(saved) ? saved : 1, 1, epubPages)
        const target = canReadBookPage(requested)
          ? requested
          : Math.min(BOOK_FREE_PAGES, epubPages)
        const locations = epubBookRef.current.locations
        const cfi = locations?.cfiFromLocation?.(target - 1)
        if (cfi) {
          void epubRenditionRef.current.display(cfi)
          setEpubPage(target)
        }
      } catch (error) {
        console.warn('Reader position restore failed:', error)
      }
      readerPositionRestoredRef.current = true
    }
  }, [
    readerOpen,
    readerBook,
    readerType,
    pdfPages,
    epubReady,
    epubLocationsReady,
    epubPages,
    accountSettings.readerRememberPosition,
    BOOK_FREE_PAGES,
    canReadBookPage,
  ])

  useEffect(() => {
    if (!readerOpen || !readerBook || !accountSettings.readerRememberPosition) return
    if (!readerPositionRestoredRef.current) return
    const key = getReaderPositionKey(readerBook)
    if (!key) return
    const page = readerType === 'pdf' ? pdfPage : epubPage
    if (!Number.isFinite(Number(page)) || Number(page) < 1) return

    try {
      localStorage.setItem(key, String(page))
    } catch {}
  }, [
    readerOpen,
    readerBook,
    readerType,
    pdfPage,
    epubPage,
    accountSettings.readerRememberPosition,
  ])

  /* =======================================================
     CONTENT
     Three sources, in order:
       1. seed* — hardcoded demo content
       2. admin* — localStorage admin panel content (kept for
          backward compatibility, per-browser only)
       3. telegram* — the real production source: Supabase
          tables kept in sync by the Telegram webhook, live-
          updated via Realtime (see src/lib/telegramContent.js)
  ======================================================= */

  const [telegramStories, setTelegramStories] = useState([])
  const [telegramBooks, setTelegramBooks] = useState([])
  const [telegramVideoStories, setTelegramVideoStories] = useState([])
  const [catalogLoadWarning, setCatalogLoadWarning] = useState(false)
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  const [catalogRetrying, setCatalogRetrying] = useState(false)
  const [catalogRetryMessage, setCatalogRetryMessage] = useState('')

  const publicTelegramStories = telegramStories.map((story) => ({
    ...story,
    episodes: (story.episodes || []).filter((episode) => !episode.isTelegramDuplicate),
  }))

  const stories = useMemo(() => ([
    ...adminStories,
    ...publicTelegramStories,
  ]), [adminStories, publicTelegramStories])

  const latestEpisodes = stories
    .flatMap((story) => (story.episodes || []).map((episode) => ({ story, episode })))
    .sort((a, b) => {
      const aTime = Date.parse(a.episode?.created_at || '')
      const bTime = Date.parse(b.episode?.created_at || '')
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && bTime !== aTime) {
        return bTime - aTime
      }
      if (Number.isFinite(aTime) !== Number.isFinite(bTime)) {
        return Number.isFinite(bTime) ? -1 : 1
      }
      const aId = Number(a.episode?.id)
      const bId = Number(b.episode?.id)
      return (Number.isFinite(bId) ? bId : 0) - (Number.isFinite(aId) ? aId : 0)
    })
    .slice(0, 10)

  const adminPanelStories = [
    ...adminStories,
    ...telegramStories,
  ]

  const books = [
    ...adminBooks,
    ...telegramBooks,
  ]

  const videoStories = [
    
    ...adminVideos,
    ...telegramVideoStories,
  ]

  useEffect(() => {
    if (!catalogLoaded || routeRestoreAttemptedRef.current) return
    const snapshot = initialRouteSnapshot
    if (!snapshot) {
      routeRestoreAttemptedRef.current = true
      setRouteRestoreReady(true)
      return
    }

    const restoredStory = snapshot.storyId == null
      ? null
      : stories.find((item) => String(item?.id) === String(snapshot.storyId))
    const restoredBook = snapshot.bookId == null
      ? null
      : books.find((item) => String(item?.id) === String(snapshot.bookId))
    const restoredVideo = snapshot.videoId == null
      ? null
      : videoStories.find((item) => String(item?.id) === String(snapshot.videoId))

    if (snapshot.page === 'story') {
      if (restoredStory) {
        setSelectedStory(restoredStory)
        setPreDetailsPage(snapshot.preDetailsPage || 'home')
        setStoryEpisodeRangeStart(0)
        setStoryEpisodeVisibleEnd(50)
      } else {
        setPage(snapshot.preDetailsPage === 'library' ? 'library' : 'home')
      }
    } else if (snapshot.page === 'book-details') {
      if (restoredBook) {
        setSelectedBook(restoredBook)
        setPreDetailsPage(snapshot.preDetailsPage || 'books')
      } else {
        setPage(snapshot.preDetailsPage === 'library' ? 'library' : 'books')
      }
    } else if (snapshot.page === 'video-details') {
      if (restoredVideo) {
        setSelectedVideo(restoredVideo)
        setPreDetailsPage(snapshot.preDetailsPage || 'videos')
      } else {
        setPage(snapshot.preDetailsPage === 'library' ? 'library' : 'videos')
      }
    }

    pendingRouteScrollRef.current = Number(snapshot.scrollY)
    routeRestoreAttemptedRef.current = true
    setRouteRestoreReady(true)
  }, [catalogLoaded, stories, books, videoStories])

  useEffect(() => {
    if (!routeRestoreReady || typeof window === 'undefined') return
    if (page === 'story' && !selectedStory) return
    if (page === 'book-details' && !selectedBook) return
    if (page === 'video-details' && !selectedVideo) return
    const y = pendingRouteScrollRef.current
    if (!Number.isFinite(y) || y < 0) return
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: 'auto' })
      pendingRouteScrollRef.current = null
    }))
  }, [routeRestoreReady, page, selectedStory, selectedBook, selectedVideo])

  useEffect(() => {
    if (!routeRestoreReady || typeof window === 'undefined') return
    const saveRoute = () => writeAppRouteSnapshot({
      page,
      storyId: selectedStory?.id ?? null,
      bookId: selectedBook?.id ?? null,
      videoId: selectedVideo?.id ?? null,
      preDetailsPage,
      scrollY: Math.max(0, Number(window.scrollY) || 0),
      savedAt: Date.now(),
    })
    saveRoute()
    window.addEventListener('pagehide', saveRoute)
    return () => window.removeEventListener('pagehide', saveRoute)
  }, [routeRestoreReady, page, selectedStory, selectedBook, selectedVideo, preDetailsPage])

  /* =======================================================
     PERSISTENCE
  ======================================================= */

  const persistStories = (list) => {
    setAdminStories(list)
    saveList('hj_admin_stories', list)
  }

  const serializeAccessType = (value) => {
    const values = Array.isArray(value) ? value : [value || 'free']
    const valid = [...new Set(values.filter((type) => ['free', 'vip', 'premium', 'ads'].includes(type)))]
    return JSON.stringify(valid.length ? valid : ['free'])
  }

  const getSupabaseStoryId = (storyId) => {
    if (typeof storyId === 'number' && Number.isFinite(storyId)) return storyId
    const text = String(storyId || '')
    if (text.startsWith('tg-story-')) {
      const id = Number(text.slice('tg-story-'.length))
      return Number.isFinite(id) ? id : null
    }
    return null
  }

  const addStory = async (story) => {
    const row = {
      title: story.title,
      genre: story.genre || 'Fantasy',
      language: story.language || 'Tamil',
      cover_url: story.cover || null,
      cover_path: story.coverPath || '',
      description: story.description || '',
      status: normalizeContentStatus(story.status),
    }

    let result = await supabase
      .from('stories')
      .insert(row)
      .select('*')
      .single()

    if (result.error) {
      const message = String(result.error.message || '')
      const schemaMismatch = /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(message)

      if (!schemaMismatch) {
        console.error('Supabase story insert error:', result.error)
        throw result.error
      }

      const legacyRow = { ...row }
      delete legacyRow.language

      result = await supabase
        .from('stories')
        .insert(legacyRow)
        .select('*')
        .single()
    }

    if (result.error) {
      console.error('Supabase story insert error:', result.error)
      throw result.error
    }

    // Reflect the committed row immediately so Admin does not depend on a
    // possibly cached public-catalog response to display a newly created story.
    const createdStory = result.data
    const createdStoryId = `tg-story-${createdStory.id}`
    setTelegramStories((current) => [
      ...current.filter((item) => item.id !== createdStoryId),
      {
        id: createdStoryId,
        title: createdStory.title || story.title,
        genre: createdStory.genre || story.genre || 'Fantasy',
        language: createdStory.language || story.language || 'Tamil',
        cover: createdStory.cover_url || story.cover || '',
        coverPath: createdStory.cover_path || story.coverPath || '',
        description: createdStory.description || story.description || '',
        accessType: createdStory.access_type || story.accessType || 'free',
        status: normalizeContentStatus(createdStory.status || story.status),
        episodes: [],
      },
    ])

    // Use a unique URL so Cloudflare's 5-minute catalog cache cannot return
    // a snapshot from before this insert. A refresh failure must not undo the
    // successful insert or remove the optimistic Admin-list entry.
    await refreshTelegramContent({ fresh: true }).catch((error) => {
      console.warn('New story saved; public catalog refresh deferred:', error)
    })

    return createdStory
  }

  const updateStory = async (storyId, updates) => {
    const supabaseId = getSupabaseStoryId(storyId)
    if (supabaseId !== null) {
      const next = {
        title: updates.title,
        genre: updates.genre,
        language: updates.language || 'Tamil',
        cover_url: updates.cover || null,
        cover_path: updates.coverPath || '',
        description: updates.description || '',
        status: normalizeContentStatus(updates.status),
        access_type: serializeAccessType(updates.accessType),
      }

      let result = await supabase.from('stories').update(next).eq('id', supabaseId)
      if (result.error) {
        const message = String(result.error.message || '')
        if (!/column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(message)) {
          throw result.error
        }
        const legacy = { ...next }
        delete legacy.language
        delete legacy.access_type
        result = await supabase.from('stories').update(legacy).eq('id', supabaseId)
      }
      if (result.error) throw result.error
      await refreshTelegramContent().catch(() => {})
      return
    }
    persistStories(adminStories.map((story) =>
      story.id === storyId ? { ...story, ...updates } : story
    ))
  }

  const addEpisodeToStory = async (storyId, episode) => {
    const supabaseId = getSupabaseStoryId(storyId)

    if (supabaseId !== null) {
      const messageId = episode.telegram_message_id ? Number(episode.telegram_message_id) : null
      const sourcePeerId = String(episode.telegram_source_peer_id || '').trim()
      const telegramImportKey = Number.isFinite(messageId)
        ? `${supabaseId}:${String(episode.telegram_source_peer_id || '').trim()}:${messageId}`
        : null
      const streamUrl = Number.isFinite(messageId)
        ? `${STREAMING_SERVER_URL}/audio/message/${encodeURIComponent(messageId)}${episode.telegram_source_peer_id ? `?source_peer_id=${encodeURIComponent(episode.telegram_source_peer_id)}` : ''}`
        : (episode.src || null)

      const accessType = episode.accessType || 'free'
      let effectiveEpisodeNumber = Number(episode.number)
      const telegramNumberRetryCount = Number(episode.__telegramNumberRetryCount) || 0

      if (Number.isFinite(messageId) && Number.isInteger(effectiveEpisodeNumber) && effectiveEpisodeNumber > 0) {
        const numberConflict = await supabase
          .from('episodes')
          .select('id,telegram_message_id')
          .eq('story_id', supabaseId)
          .eq('number', effectiveEpisodeNumber)
          .limit(1)
          .maybeSingle()

        if (numberConflict.error) {
          const message = String(numberConflict.error.message || '')
          const schemaMismatch = /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205|relation .* does not exist/i.test(message)
          if (!schemaMismatch) throw numberConflict.error
        } else if (numberConflict.data?.id && Number(numberConflict.data.telegram_message_id) !== messageId) {
          const [maxNumberResult, maxLegacyResult] = await Promise.all([
            supabase.from('episodes').select('number').eq('story_id', supabaseId).not('number', 'is', null).order('number', { ascending: false }).limit(1),
            supabase.from('episodes').select('episode_number').eq('story_id', supabaseId).not('episode_number', 'is', null).order('episode_number', { ascending: false }).limit(1),
          ])
          if (maxNumberResult.error) throw maxNumberResult.error
          if (maxLegacyResult.error) throw maxLegacyResult.error
          effectiveEpisodeNumber = Math.max(
            Number(maxNumberResult.data?.[0]?.number) || 0,
            Number(maxLegacyResult.data?.[0]?.episode_number) || 0,
          ) + 1
        }
      }


      if (Number.isFinite(messageId)) {
        let duplicateQuery = supabase
          .from('episodes')
          .select('id,story_id,telegram_message_id')
          .eq('story_id', supabaseId)
          .eq('telegram_message_id', messageId)
        if (sourcePeerId) duplicateQuery = duplicateQuery.eq('telegram_source_peer_id', sourcePeerId)
        const duplicateByMessage = await duplicateQuery.limit(1).maybeSingle()

        if (duplicateByMessage.error) {
          const message = String(duplicateByMessage.error.message || '')
          const schemaMismatch =
            /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(message)
          if (!schemaMismatch || sourcePeerId) throw duplicateByMessage.error
        } else if (duplicateByMessage.data?.id) {
          return { status: 'duplicate', id: duplicateByMessage.data.id }
        }
      }

      if (telegramImportKey) {
        const duplicateLookup = await supabase
          .from('episodes')
          .select('id')
          .eq('telegram_import_key', telegramImportKey)
          .limit(1)
          .maybeSingle()

        if (duplicateLookup.error) {
          const message = String(duplicateLookup.error.message || '')
          const schemaMismatch =
            /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(message)
          if (!schemaMismatch) throw duplicateLookup.error
        } else if (duplicateLookup.data?.id) {
          return { status: 'duplicate', id: duplicateLookup.data.id }
        }
      }

      let hybridRow = {
        story_id: supabaseId,
        episode_number: effectiveEpisodeNumber,
        number: effectiveEpisodeNumber,
        title: String(episode.title || 'Untitled Episode'),
        audio_url: streamUrl,
        file_url: streamUrl,
        type: episode.type || 'audio',
        file_path: episode.filePath || '',
        access_type: serializeAccessType(accessType),
        language: episode.language || 'Tamil',
        available: episode.available !== false,
        ...(Number.isFinite(messageId) ? { telegram_message_id: messageId } : {}),
        ...(Number.isFinite(messageId) && episode.telegram_source_channel ? { telegram_source_channel: String(episode.telegram_source_channel) } : {}),
        ...(Number.isFinite(messageId) && episode.telegram_source_peer_id ? { telegram_source_peer_id: String(episode.telegram_source_peer_id) } : {}),
        ...(telegramImportKey ? { telegram_import_key: telegramImportKey } : {}),
      }

      // Bulk Telegram scan persists the private source mapping on the Worker
      // before returning message metadata. The importer intentionally sends only
      // the public peer/message identity, so do not attempt a second incomplete
      // upsert here. Keep the client upsert for callers that provide full metadata.
      const hasCompleteTelegramSourceMetadata = Boolean(
        episode.telegram_source_access_hash &&
        episode.telegram_source_document_id &&
        episode.telegram_source_file_size &&
        episode.telegram_source_mime_type &&
        episode.telegram_source_file_name
      )
      if (hasCompleteTelegramSourceMetadata) {
        await upsertTelegramSourceMapping({ mediaKind: 'audio', sourcePeerId: episode.telegram_source_peer_id, messageId, accessHash: episode.telegram_source_access_hash, documentId: episode.telegram_source_document_id, fileSize: episode.telegram_source_file_size, mimeType: episode.telegram_source_mime_type, fileName: episode.telegram_source_file_name })
      }

      let result = await supabase.from('episodes').insert(hybridRow)
      let recoveredFromNumberConflict = false

      if (result.error) {
        const isDuplicate =
          String(result.error.code || '') === '23505' ||
          /duplicate key value violates unique constraint|episodes_telegram_import_key/i.test(
            String(result.error.message || '')
          )

        if (
          isDuplicate &&
          telegramImportKey &&
          /episodes_story_number_unique|duplicate key.*story_id.*number|episodes.*number/i.test(
            String(result.error.message || '')
          )
        ) {
          const [maxNumberResult, maxLegacyResult] = await Promise.all([
            supabase.from('episodes').select('number').eq('story_id', supabaseId).not('number', 'is', null).order('number', { ascending: false }).limit(1),
            supabase.from('episodes').select('episode_number').eq('story_id', supabaseId).not('episode_number', 'is', null).order('episode_number', { ascending: false }).limit(1),
          ])
          if (maxNumberResult.error) throw maxNumberResult.error
          if (maxLegacyResult.error) throw maxLegacyResult.error

          effectiveEpisodeNumber = Math.max(
            Number(maxNumberResult.data?.[0]?.number) || 0,
            Number(maxLegacyResult.data?.[0]?.episode_number) || 0,
          ) + 1

          hybridRow = {
            ...hybridRow,
            episode_number: effectiveEpisodeNumber,
            number: effectiveEpisodeNumber,
          }

          result = await supabase.from('episodes').insert(hybridRow)
          recoveredFromNumberConflict = !result.error

          if (
            result.error &&
            telegramNumberRetryCount < 3 &&
            /duplicate key value violates unique constraint|23505/i.test(String(result.error.message || '')) &&
            /episodes_story_number_unique|story_id.*number|episodes.*number/i.test(String(result.error.message || ''))
          ) {
            return addEpisodeToStory(storyId, {
              ...episode,
              number: effectiveEpisodeNumber,
              __telegramNumberRetryCount: telegramNumberRetryCount + 1,
            })
          }
        }

        if (isDuplicate && telegramImportKey && !recoveredFromNumberConflict) {
          const duplicateLookup = await supabase
            .from('episodes')
            .select('id')
            .eq('telegram_import_key', telegramImportKey)
            .limit(1)
            .maybeSingle()

          if (duplicateLookup.error) throw duplicateLookup.error
          return { status: 'duplicate', id: duplicateLookup.data?.id ?? null }
        }

        const message = String(result.error.message || '')
        const schemaMismatch =
          /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205|relation .* does not exist/i.test(message)

        if (schemaMismatch && episode.telegram_source_channel) {
          throw new Error('Telegram source mapping column is not installed. Apply the Phase 3 Telegram source mapping migration before importing channel episodes.')
        }

        if (!schemaMismatch) {
          console.error('Supabase episode insert error:', {
            code: result.error.code,
            status: result.error.status,
            message: result.error.message,
            details: result.error.details,
            hint: result.error.hint,
          })
          throw result.error
        }

        const modernRow = {
          story_id: supabaseId,
          number: effectiveEpisodeNumber,
          title: String(episode.title || 'Untitled Episode'),
          type: episode.type || 'audio',
          file_url: streamUrl,
          file_path: episode.filePath || '',
          access_type: serializeAccessType(accessType),
          language: episode.language || 'Tamil',
          available: episode.available !== false,
          ...(Number.isFinite(messageId) ? { telegram_message_id: messageId } : {}),
          ...(telegramImportKey ? { telegram_import_key: telegramImportKey } : {}),
        }

        result = await supabase.from('episodes').insert(modernRow)

        if (result.error) {
          const isModernDuplicate =
            String(result.error.code || '') === '23505' ||
            /duplicate key value violates unique constraint|episodes_telegram_import_key/i.test(
              String(result.error.message || '')
            )

          if (isModernDuplicate && telegramImportKey) {
            const duplicateLookup = await supabase
              .from('episodes')
              .select('id')
              .eq('telegram_import_key', telegramImportKey)
              .limit(1)
              .maybeSingle()
            if (duplicateLookup.error) throw duplicateLookup.error
            return { status: 'duplicate', id: duplicateLookup.data?.id ?? null }
          }

          const modernMessage = String(result.error.message || '')
          const modernSchemaMismatch =
            /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205|relation .* does not exist/i.test(modernMessage)

          if (!modernSchemaMismatch) {
            console.error('Supabase modern episode insert error:', {
              code: result.error.code,
              status: result.error.status,
              message: result.error.message,
              details: result.error.details,
              hint: result.error.hint,
            })
            throw result.error
          }

          const legacyRow = {
            story_id: supabaseId,
            episode_number: effectiveEpisodeNumber,
            title: String(episode.title || 'Untitled Episode'),
            audio_url: streamUrl,
          }

          result = await supabase.from('episodes').insert(legacyRow)

          if (result.error) {
            const isLegacyDuplicate =
              String(result.error.code || '') === '23505' ||
              /duplicate key value violates unique constraint|episodes_telegram_import_key/i.test(
                String(result.error.message || '')
              )

            if (isLegacyDuplicate && telegramImportKey) {
              const duplicateLookup = await supabase
                .from('episodes')
                .select('id')
                .eq('telegram_import_key', telegramImportKey)
                .limit(1)
                .maybeSingle()
              if (duplicateLookup.error) throw duplicateLookup.error
              return { status: 'duplicate', id: duplicateLookup.data?.id ?? null }
            }

            console.error('Supabase legacy episode insert error:', {
              code: result.error.code,
              status: result.error.status,
              message: result.error.message,
              details: result.error.details,
              hint: result.error.hint,
            })
            throw result.error
          }

          const metadata = {
            access_type: serializeAccessType(accessType),
            language: episode.language || 'Tamil',
            available: episode.available !== false,
            ...(Number.isFinite(messageId) ? { telegram_message_id: messageId } : {}),
            ...(episode.filePath ? { file_path: episode.filePath } : {}),
            file_url: streamUrl,
            ...(telegramImportKey ? { telegram_import_key: telegramImportKey } : {}),
          }

          for (const [column, value] of Object.entries(metadata)) {
            const { error: metadataError } = await supabase
              .from('episodes')
              .update({ [column]: value })
              .eq('story_id', supabaseId)
              .eq('episode_number', effectiveEpisodeNumber)

            if (
              metadataError &&
              !/column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(
                String(metadataError.message || '')
              )
            ) {
              console.warn('Episode metadata update skipped:', column, metadataError.message || metadataError)
            }
          }
        }
      }

      try {
        // Episode writes must bypass the 5-minute edge/browser catalog cache.
        await refreshTelegramContent({ fresh: true })
      } catch (error) {
        // Preserve the successful database write; a later page refresh can retry.
        console.warn('Episode saved; fresh catalog refresh deferred:', error)
      }

      return { status: 'imported' }
    }

    persistStories(adminStories.map((story) =>
      story.id === storyId
        ? { ...story, episodes: [...(story.episodes || []), episode] }
        : story
    ))
    return { status: 'imported-local' }
  }

  const updateEpisode = async (storyId, episodeNumber, updates, episodeId = null, options = {}) => {
    const supabaseId = getSupabaseStoryId(storyId)
    if (supabaseId !== null) {
      const number = Number(updates.number ?? episodeNumber)
      const targetId = Number(episodeId)
      const baseUpdate = {
        number,
        episode_number: number,
        title: updates.title,
        type: updates.type || 'audio',
        file_url: updates.src || null,
        ...(updates.filePath !== undefined ? { file_path: updates.filePath || '' } : {}),
        ...(updates.accessType !== undefined ? { access_type: serializeAccessType(updates.accessType) } : {}),
        ...(updates.language !== undefined ? { language: updates.language || 'Tamil' } : {}),
        ...(updates.available !== undefined ? { available: updates.available !== false } : {}),
      }
      if (updates.telegram_message_id) baseUpdate.telegram_message_id = Number(updates.telegram_message_id)
      if (updates.telegram_source_peer_id) baseUpdate.telegram_source_peer_id = String(updates.telegram_source_peer_id)
      if (updates.telegram_source_channel) baseUpdate.telegram_source_channel = String(updates.telegram_source_channel)

      const buildUpdateQuery = (table, row, legacy = false) => {
        let query = supabase.from(table).update(row).eq('story_id', supabaseId)
        if (Number.isInteger(targetId) && targetId > 0) {
          query = query.eq('id', targetId)
        } else {
          query = query.eq(legacy ? 'episode_number' : 'number', Number(episodeNumber))
        }
        return query.select('id')
      }

      let response = await buildUpdateQuery('episodes', baseUpdate)

      if (response.error) {
        const message = String(response.error.message || '')
        const schemaMismatch =
          /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205|relation .* does not exist/i.test(message)
        if (!schemaMismatch) throw response.error

        const legacyRow = {
          episode_number: number,
          title: updates.title,
          audio_url: updates.src || null,
        }
        response = await buildUpdateQuery('episodes', legacyRow, true)
        if (response.error) throw response.error
        if (!Array.isArray(response.data) || response.data.length !== 1 || Number(response.data[0]?.id) !== targetId) {
          throw new Error('Legacy episode link did not update exactly the expected database row.')
        }

        const metadata = {
          ...(updates.accessType !== undefined ? { access_type: serializeAccessType(updates.accessType) } : {}),
          ...(updates.language !== undefined ? { language: updates.language || 'Tamil' } : {}),
          ...(updates.available !== undefined ? { available: updates.available !== false } : {}),
          ...(updates.telegram_message_id ? { telegram_message_id: Number(updates.telegram_message_id) } : {}),
          ...(updates.telegram_source_peer_id ? { telegram_source_peer_id: String(updates.telegram_source_peer_id) } : {}),
          ...(updates.telegram_source_channel ? { telegram_source_channel: String(updates.telegram_source_channel) } : {}),
          ...(updates.filePath !== undefined ? { file_path: updates.filePath || '' } : {}),
          ...(updates.src !== undefined ? { file_url: updates.src || null } : {}),
        }

        for (const [column, value] of Object.entries(metadata)) {
          const metadataQuery = buildUpdateQuery('episodes', { [column]: value }, true)
          const metadataResponse = await metadataQuery
          const metadataError = metadataResponse.error
          if (!metadataError && (!Array.isArray(metadataResponse.data) || metadataResponse.data.length !== 1 || Number(metadataResponse.data[0]?.id) !== targetId)) {
            throw new Error('Legacy episode metadata update did not affect the expected database row.')
          }
          if (metadataError) {
            const schemaMismatch = /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(
              String(metadataError.message || '')
            )
            const requiredTelegramIdentity = ['telegram_message_id', 'telegram_source_peer_id', 'telegram_source_channel'].includes(column)
            if (!schemaMismatch || requiredTelegramIdentity) throw metadataError
          }
        }
      }

      if (!Array.isArray(response.data) || response.data.length !== 1 || Number(response.data[0]?.id) !== targetId) {
        throw new Error('Episode link did not update exactly the expected database row.')
      }

      if (!options.deferRefresh) {
        try {
          await refreshTelegramContent()
        } catch {}
      }

      return
    }

    persistStories(adminStories.map((story) =>
      story.id === storyId
        ? { ...story, episodes: (story.episodes || []).map((ep) => ep.number === episodeNumber ? { ...ep, ...updates } : ep) }
        : story
    ))
  }

  const deleteEpisode = async (storyId, episodeId) => {
    const supabaseId = getSupabaseStoryId(storyId)
    const numericEpisodeId = Number(episodeId)

    if (supabaseId !== null) {
      if (!Number.isInteger(numericEpisodeId) || numericEpisodeId <= 0) {
        throw new Error('Episode database ID is missing or invalid.')
      }

      const existing = await supabase
        .from('episodes')
        .select('id,story_id')
        .eq('id', numericEpisodeId)
        .eq('story_id', supabaseId)
        .maybeSingle()

      if (existing.error) throw existing.error
      if (!existing.data) {
        throw new Error('Episode was not found in the database; nothing was deleted.')
      }

      const deletion = await supabase
        .from('episodes')
        .delete()
        .eq('id', numericEpisodeId)
        .eq('story_id', supabaseId)
        .select('id')

      if (deletion.error) throw deletion.error
      if (!Array.isArray(deletion.data) || deletion.data.length !== 1 || Number(deletion.data[0]?.id) !== numericEpisodeId) {
        throw new Error('Episode delete did not affect the expected database row.')
      }

      const verify = await supabase
        .from('episodes')
        .select('id')
        .eq('id', numericEpisodeId)
        .maybeSingle()

      if (verify.error) throw verify.error
      if (verify.data) {
        throw new Error('Episode delete could not be verified; the database row still exists.')
      }

      await refreshTelegramContent({ fresh: true })
      return { deletedId: numericEpisodeId }
    }

    persistStories(adminStories.map((story) =>
      story.id === storyId
        ? {
            ...story,
            episodes: (story.episodes || []).filter((ep) =>
              ep.id != null
                ? Number(ep.id) !== numericEpisodeId
                : Number(ep.number) !== numericEpisodeId
            ),
          }
        : story
    ))
    return { deletedId: numericEpisodeId }
  }

  const deleteAdminStory = async (storyId) => {
    const supabaseId = getSupabaseStoryId(storyId)
    if (supabaseId !== null) {
      const { data, error } = await supabase.from('stories').delete().eq('id', supabaseId).select('id')
      if (error) throw error
      if (!Array.isArray(data) || data.length !== 1 || Number(data[0]?.id) !== supabaseId) throw new Error('Story delete did not affect the expected database row.')
      const verify = await supabase.from('stories').select('id').eq('id', supabaseId).maybeSingle()
      if (verify.error) throw verify.error
      if (verify.data) throw new Error('Story delete could not be verified; the database row still exists.')
      await refreshTelegramContent({ fresh: true })
      return
    }
    persistStories(adminStories.filter((story) => story.id !== storyId))
  }

  const persistBooks = (list) => {
    setAdminBooks(list)
    saveList(
      'hj_admin_books',
      list
    )
  }

  const persistVideos = (list) => {
    setAdminVideos(list)
    saveList(
      'hj_admin_videos',
      list
    )
  }

  const getSupabaseBookId = (bookId) => {
    const text = String(bookId || '')
    if (text.startsWith('tg-book-')) {
      const id = Number(text.slice('tg-book-'.length))
      return Number.isFinite(id) ? id : null
    }
    return null
  }

  const getSupabaseVideoId = (videoId) => {
    const text = String(videoId || '')
    if (text.startsWith('tg-video-')) {
      const id = Number(text.slice('tg-video-'.length))
      return Number.isFinite(id) ? id : null
    }
    return null
  }

  const refreshTelegramContent = async (options = {}) => {
    const data = await fetchTelegramContent(options)
    setTelegramStories(data.stories)
    setTelegramBooks(data.books)
    setTelegramVideoStories(data.videoStories)
    return data
  }

  const retryPublicCatalog = async () => {
    if (catalogRetrying) return
    setCatalogRetrying(true)
    try {
      const data = await fetchTelegramContent()
      setTelegramStories(data.stories)
      setTelegramBooks(data.books)
      setTelegramVideoStories(data.videoStories)
      setCatalogLoadWarning(false)
      setCatalogRetryMessage('')
    } catch (error) {
      setCatalogLoadWarning(true)
      if (error?.message === 'PUBLIC_CATALOG_COOLDOWN') {
        setCatalogRetryMessage('Automatic retry is paused briefly to protect service quota. Please wait a few minutes before trying again.')
      } else {
        setCatalogRetryMessage('The catalog is still unavailable. Please try again later.')
        console.warn('Public story catalog retry failed.')
      }
    } finally {
      setCatalogRetrying(false)
    }
  }

  const addBook = async (book) => {
    const messageId = book.telegram_message_id ? Number(book.telegram_message_id) : null
    const row = {
      title: book.title,
      author: book.author || '',
      description: book.description || '',
      type: book.type || 'pdf',
      category: book.category || 'Other',
      cover_url: book.cover || null,
      cover_path: book.coverPath || '',
      file_url: book.file || null,
      file_path: book.filePath || '',
      telegram_message_id: Number.isFinite(messageId) ? messageId : null,
      telegram_source_channel: book.telegram_source_channel || null,
      telegram_source_peer_id: book.telegram_source_peer_id || null,
      language: book.language || 'Tamil',
      access_type: serializeAccessType(book.accessType),
      volumes: stripTelegramVolumeCredentials(book.volumes),
      status: normalizeContentStatus(book.status),
    }

    await persistBookTelegramMappings(book)
    let result = await supabase.from('books').insert(row).select('*').single()

    if (result.error) {
      const message = String(result.error.message || '')
      const isSchemaMismatch =
        /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205|relation .* does not exist/i.test(message)

      if (isSchemaMismatch && (book.telegram_source_channel || book.telegram_source_peer_id)) {
        throw new Error('Telegram source mapping columns are not installed. Apply the Phase 3 Telegram source mapping migration before importing channel books.')
      }

      if (!isSchemaMismatch || !Number.isFinite(messageId)) {
        console.error('Supabase book insert error:', {
          code: result.error.code,
          status: result.error.status,
          message: result.error.message,
          details: result.error.details,
          hint: result.error.hint,
        })
        throw result.error
      }

      const legacyRow = {
        title: book.title,
        author: book.author || '',
        description: book.description || '',
        type: book.type || 'pdf',
        category: book.category || 'Other',
        cover_file_id: null,
        file_id: `tg-document:${messageId}`,
        access_type: serializeAccessType(book.accessType),
      }

      result = await supabase.from('books').insert(legacyRow).select('*').single()
      if (result.error) {
        console.error('Supabase legacy book insert error:', {
          code: result.error.code,
          status: result.error.status,
          message: result.error.message,
          details: result.error.details,
          hint: result.error.hint,
        })
        throw result.error
      }
    }

    try {
      await refreshTelegramContent()
    } catch {
      // Database write succeeded; Realtime or the next reload will refresh the UI.
    }
    return result.data
  }


  const updateBook = async (bookId, updates) => {
    const supabaseId = getSupabaseBookId(bookId)
    if (supabaseId !== null) {
      const next = {
        title: updates.title,
        author: updates.author || '',
        description: updates.description || '',
        type: updates.type || 'pdf',
        category: updates.category || 'Other',
        cover_url: updates.cover || null,
        cover_path: updates.coverPath || '',
        file_url: updates.file || null,
        file_path: updates.filePath || '',
        telegram_message_id: updates.telegram_message_id ? Number(updates.telegram_message_id) : null,
        telegram_source_channel: updates.telegram_source_channel || null,
        telegram_source_peer_id: updates.telegram_source_peer_id || null,
        language: updates.language || 'Tamil',
        access_type: serializeAccessType(updates.accessType),
        volumes: stripTelegramVolumeCredentials(updates.volumes),
        status: normalizeContentStatus(updates.status),
      }

      await persistBookTelegramMappings(updates)
      let result = await supabase.from('books').update(next).eq('id', supabaseId)
      if (result.error) {
        const message = String(result.error.message || '')
        if (!/column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(message)) {
          throw result.error
        }
        const legacy = { ...next }
        delete legacy.language
        result = await supabase.from('books').update(legacy).eq('id', supabaseId)
      }
      if (result.error) throw result.error
      await refreshTelegramContent()
      return
    }

    persistBooks(adminBooks.map((book) =>
      book.id === bookId ? { ...book, ...updates } : book
    ))
  }

  const deleteAdminBook = async (bookId) => {
    const supabaseId = getSupabaseBookId(bookId)
    if (supabaseId !== null) {
      const { data, error } = await supabase.from('books').delete().eq('id', supabaseId).select('id')
      if (error) throw error
      if (!Array.isArray(data) || data.length !== 1 || Number(data[0]?.id) !== supabaseId) throw new Error('Book delete did not affect the expected database row.')
      const verify = await supabase.from('books').select('id').eq('id', supabaseId).maybeSingle()
      if (verify.error) throw verify.error
      if (verify.data) throw new Error('Book delete could not be verified; the database row still exists.')
      await refreshTelegramContent()
      return
    }

    persistBooks(adminBooks.filter((book) => book.id !== bookId))
    if (selectedBook?.id === bookId) {
      setSelectedBook(null)
      setPage('home')
    }
  }

  const addVideoStory = async (video) => {
    const row = {
      title: video.title,
      category: video.category || 'Action',
      cover_url: video.cover || null,
      cover_path: video.coverPath || '',
      telegram_message_id: video.telegram_message_id ? Number(video.telegram_message_id) : null,
      language: video.language || 'Tamil',
      access_type: serializeAccessType(video.accessType),
      status: normalizeContentStatus(video.status),
    }

    let result = await supabase
      .from('video_stories')
      .insert(row)
      .select('*')
      .single()

    if (result.error) {
      const message = String(result.error.message || '')
      const schemaMismatch = /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205|relation .* does not exist/i.test(message)
      if (!schemaMismatch) {
        console.error('Supabase video story insert error:', result.error)
        throw result.error
      }
      const legacyRow = { ...row }
      delete legacyRow.language
      result = await supabase
        .from('video_stories')
        .insert(legacyRow)
        .select('*')
        .single()
    }

    if (result.error) {
      console.error('Supabase video story insert error:', result.error)
      throw result.error
    }

    const data = result.data
    const episodes = Array.isArray(video.episodes) ? video.episodes : []
    if (episodes.length) {
      const rows = episodes.map((episode, index) => ({
        video_story_id: data.id,
        number: Number(episode.number || index + 1),
        title: episode.title || `Episode ${String(index + 1).padStart(2, '0')}`,
        file_url: episode.src || null,
        file_path: episode.filePath || '',
        telegram_message_id: episode.telegram_message_id ? Number(episode.telegram_message_id) : null,
        access_type: serializeAccessType(episode.accessType),
        available: episode.available !== false,
      }))
      const { error: episodeError } = await supabase.from('video_episodes').insert(rows)
      if (episodeError) {
        console.error('Supabase video episode insert error:', episodeError)
        throw episodeError
      }
    }

    await refreshTelegramContent()
    return data
  }

  const updateVideoStory = async (videoId, updates) => {
    const supabaseId = getSupabaseVideoId(videoId)
    if (supabaseId !== null) {
      const next = {
        title: updates.title,
        category: updates.category || 'Action',
        cover_url: updates.cover || null,
        cover_path: updates.coverPath || '',
        telegram_message_id: updates.telegram_message_id ? Number(updates.telegram_message_id) : null,
        language: updates.language || 'Tamil',
        access_type: serializeAccessType(updates.accessType),
        status: normalizeContentStatus(updates.status),
      }

      let result = await supabase.from('video_stories').update(next).eq('id', supabaseId)
      if (result.error) {
        const message = String(result.error.message || '')
        if (!/column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205/i.test(message)) {
          throw result.error
        }
        const legacy = { ...next }
        delete legacy.language
        result = await supabase.from('video_stories').update(legacy).eq('id', supabaseId)
      }
      if (result.error) throw result.error
      try {
        await refreshTelegramContent()
      } catch {
        // The database write already succeeded; Realtime or the next reload will refresh the UI.
      }
      return
    }

    persistVideos(adminVideos.map((video) =>
      video.id === videoId ? { ...video, ...updates } : video
    ))
  }

  const addVideoEpisode = async (videoId, episode) => {
    const supabaseId = getSupabaseVideoId(videoId)
    if (supabaseId !== null) {
      const messageId = episode.telegram_message_id ? Number(episode.telegram_message_id) : null
      const streamUrl = Number.isFinite(messageId)
        ? `${STREAMING_SERVER_URL}/video/message/${encodeURIComponent(messageId)}${episode.telegram_source_peer_id ? `?source_peer_id=${encodeURIComponent(episode.telegram_source_peer_id)}` : ''}`
        : (episode.src || null)

      const row = {
        video_story_id: supabaseId,
        number: Number(episode.number),
        title: episode.title,
        type: 'video',
        file_url: streamUrl,
        file_path: episode.filePath || '',
        telegram_message_id: Number.isFinite(messageId) ? messageId : null,
        telegram_source_channel: Number.isFinite(messageId) ? String(episode.telegram_source_channel || '') : null,
        telegram_source_peer_id: Number.isFinite(messageId) && episode.telegram_source_peer_id ? String(episode.telegram_source_peer_id) : null,
        access_type: serializeAccessType(episode.accessType),
        available: episode.available !== false,
      }

      // The Telegram scan Worker has already persisted the complete private mapping.
      // Avoid a second incomplete browser upsert unless the full metadata tuple is present.
      const hasCompleteTelegramSourceMetadata = Boolean(
        episode.telegram_source_access_hash &&
        episode.telegram_source_document_id &&
        episode.telegram_source_file_size &&
        episode.telegram_source_mime_type &&
        episode.telegram_source_file_name
      )
      if (hasCompleteTelegramSourceMetadata) {
        await upsertTelegramSourceMapping({ mediaKind: 'video', sourcePeerId: episode.telegram_source_peer_id, messageId, accessHash: episode.telegram_source_access_hash, documentId: episode.telegram_source_document_id, fileSize: episode.telegram_source_file_size, mimeType: episode.telegram_source_mime_type, fileName: episode.telegram_source_file_name })
      }

      let result = await supabase.from('video_episodes').insert(row)

      if (result.error) {
        const message = String(result.error.message || '')
        const isSchemaMismatch =
          /column .* does not exist|Could not find the .* column|schema cache|PGRST204|PGRST205|relation .* does not exist/i.test(message)

        if (isSchemaMismatch && episode.telegram_source_channel) {
          throw new Error('Telegram source mapping column is not installed. Apply the Phase 3 Telegram source mapping migration before importing channel episodes.')
        }

        if (!isSchemaMismatch || !Number.isFinite(messageId)) {
          console.error('Supabase video episode insert error:', {
            code: result.error.code,
            status: result.error.status,
            message: result.error.message,
            details: result.error.details,
            hint: result.error.hint,
          })
          throw result.error
        }

        const legacyRow = {
          video_story_id: supabaseId,
          number: Number(episode.number),
          title: episode.title,
          file_id: `tg-video:${messageId}`,
          access_type: serializeAccessType(episode.accessType),
          available: episode.available !== false,
        }

        result = await supabase.from('video_episodes').insert(legacyRow)
        if (result.error) {
          console.error('Supabase legacy video episode insert error:', {
            code: result.error.code,
            status: result.error.status,
            message: result.error.message,
            details: result.error.details,
            hint: result.error.hint,
          })
          throw result.error
        }
      }

      try {
        await refreshTelegramContent()
      } catch {
        // Database write succeeded; Realtime or the next reload will refresh the UI.
      }
      return
    }

    persistVideos(adminVideos.map((video) =>
      video.id === videoId
        ? { ...video, episodes: [...(video.episodes || []), episode] }
        : video
    ))
  }


  const updateVideoEpisode = async (videoId, episodeNumber, updates, episodeId = null) => {
    const supabaseId = getSupabaseVideoId(videoId)
    if (supabaseId !== null) {
      let numericEpisodeId = Number(episodeId)
      if (!Number.isInteger(numericEpisodeId) || numericEpisodeId <= 0) {
        const lookup = await supabase.from('video_episodes').select('id').eq('video_story_id', supabaseId).eq('number', Number(episodeNumber)).order('id', { ascending: true }).limit(1).maybeSingle()
        if (lookup.error) throw lookup.error
        if (!lookup.data?.id) throw new Error('Video episode database ID could not be resolved safely.')
        numericEpisodeId = Number(lookup.data.id)
      }

      const videoUpdate = {
        number: Number(updates.number || episodeNumber),
        title: updates.title,
        ...(updates.src !== undefined ? { file_url: updates.src || null } : {}),
        ...(updates.filePath !== undefined ? { file_path: updates.filePath || '' } : {}),
        ...(updates.telegram_message_id ? { telegram_message_id: Number(updates.telegram_message_id) } : {}),
        ...(updates.telegram_source_peer_id ? { telegram_source_peer_id: String(updates.telegram_source_peer_id) } : {}),
        ...(updates.telegram_source_channel ? { telegram_source_channel: String(updates.telegram_source_channel) } : {}),
        ...(updates.accessType !== undefined ? { access_type: serializeAccessType(updates.accessType) } : {}),
        ...(updates.available !== undefined ? { available: updates.available !== false } : {}),
      }
      const { error } = await supabase.from('video_episodes').update(videoUpdate).eq('video_story_id', supabaseId).eq('id', numericEpisodeId)
      if (error) throw error
      await refreshTelegramContent()
      return
    }

    persistVideos(adminVideos.map((video) =>
      video.id === videoId
        ? {
          ...video,
          episodes: (video.episodes || []).map((episode) =>
            Number.isInteger(Number(episodeId)) && Number(episodeId) > 0
              ? Number(episode.id) === Number(episodeId) ? { ...episode, ...updates } : episode
              : episode.number === episodeNumber ? { ...episode, ...updates } : episode
          ),
        }
        : video
    ))
  }

  const deleteVideoEpisode = async (videoId, episodeNumber, episodeId = null) => {
    const supabaseId = getSupabaseVideoId(videoId)
    if (supabaseId !== null) {
      let numericEpisodeId = Number(episodeId)
      if (!Number.isInteger(numericEpisodeId) || numericEpisodeId <= 0) {
        const lookup = await supabase.from('video_episodes').select('id').eq('video_story_id', supabaseId).eq('number', Number(episodeNumber)).order('id', { ascending: true }).limit(1).maybeSingle()
        if (lookup.error) throw lookup.error
        if (!lookup.data?.id) throw new Error('Video episode was not found in the database; nothing was deleted.')
        numericEpisodeId = Number(lookup.data.id)
      }

      const existing = await supabase.from('video_episodes').select('id,video_story_id').eq('id', numericEpisodeId).eq('video_story_id', supabaseId).maybeSingle()
      if (existing.error) throw existing.error
      if (!existing.data) throw new Error('Video episode was not found in the database; nothing was deleted.')

      const deletion = await supabase.from('video_episodes').delete().eq('id', numericEpisodeId).eq('video_story_id', supabaseId).select('id')
      if (deletion.error) throw deletion.error
      if (!Array.isArray(deletion.data) || deletion.data.length !== 1 || Number(deletion.data[0]?.id) !== numericEpisodeId) {
        throw new Error('Video episode delete did not affect the expected database row.')
      }

      const verify = await supabase.from('video_episodes').select('id').eq('id', numericEpisodeId).maybeSingle()
      if (verify.error) throw verify.error
      if (verify.data) throw new Error('Video episode delete could not be verified; the database row still exists.')

      await refreshTelegramContent()
      return { deletedId: numericEpisodeId }
    }

    persistVideos(adminVideos.map((video) =>
      video.id === videoId
        ? { ...video, episodes: (video.episodes || []).filter((episode) => (
            Number.isInteger(Number(episodeId)) && Number(episodeId) > 0
              ? Number(episode.id) !== Number(episodeId)
              : episode.number !== episodeNumber
          )) }
        : video
    ))
    return { deletedId: Number(episodeId) || Number(episodeNumber) }
  }

  const deleteAdminVideo = async (videoId) => {
    const supabaseId = getSupabaseVideoId(videoId)
    if (supabaseId !== null) {
      const { data, error } = await supabase.from('video_stories').delete().eq('id', supabaseId).select('id')
      if (error) throw error
      if (!Array.isArray(data) || data.length !== 1 || Number(data[0]?.id) !== supabaseId) throw new Error('Video story delete did not affect the expected database row.')
      const verify = await supabase.from('video_stories').select('id').eq('id', supabaseId).maybeSingle()
      if (verify.error) throw verify.error
      if (verify.data) throw new Error('Video story delete could not be verified; the database row still exists.')
      await refreshTelegramContent()
      return
    }

    persistVideos(adminVideos.filter((video) => video.id !== videoId))
    if (selectedVideo?.id === videoId) {
      setSelectedVideo(null)
      setPage('home')
    }
  }

  /* =======================================================
     AUTH
  ======================================================= */

  useEffect(() => {
    if (!currentEpisode || !audioRef.current) return undefined

    const element = audioRef.current
    const syncPlayingState = () => setIsPlaying(!element.paused)

    element.addEventListener('play', syncPlayingState)
    element.addEventListener('pause', syncPlayingState)
    element.addEventListener('ended', syncPlayingState)

    return () => {
      element.removeEventListener('play', syncPlayingState)
      element.removeEventListener('pause', syncPlayingState)
      element.removeEventListener('ended', syncPlayingState)
    }
  }, [currentEpisode])


  useEffect(() => {
    if (!user?.id) return undefined

    const timer = window.setTimeout(() => {
      void linkAnalyticsSessionToUser()
    }, 0)

    return () => window.clearTimeout(timer)
  }, [user?.id])

  useEffect(() => {
    let mounted = true

    const markRecoveryReady = (session) => {
      if (!mounted || !session?.user) return
      setUser(session.user)
      setRecoveryEmail(String(session.user.email || ''))
      setPasswordRecoveryOpen(true)
      setPasswordRecoveryStatus('ready')
      setRecoveryError('')
      setRecoveryMessage('')
      setPasswordRecoveryMarker(true)
    }

    const markRecoveryFailure = (message) => {
      if (!mounted) return
      setPasswordRecoveryOpen(true)
      setPasswordRecoveryStatus('error')
      setRecoveryError(message)
      setRecoveryMessage('')
      setRecoveryPassword('')
      setRecoveryPasswordConfirm('')
      setPasswordRecoveryMarker(false)
    }

    const {
      data: listener,
    } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (event === 'PASSWORD_RECOVERY') {
          if (session?.user) {
            markRecoveryReady(session)
          } else {
            markRecoveryFailure('The password-recovery session could not be established. Request a new reset email.')
          }
          return
        }

        setUser(session?.user ?? null)
      }
    )

    const finishAuthRedirect = async () => {
      try {
        const callback = getAuthRecoveryParams(window.location)
        const recoverySignal = callback.isRecoveryFlow || (callback.isResetPath && hasPasswordRecoveryMarker())
        const recoveryPage = callback.isResetPath || callback.isRecoveryFlow

        if (recoveryPage) {
          setPasswordRecoveryOpen(true)
          setPasswordRecoveryStatus('processing')
          setRecoveryError('')
          setRecoveryMessage('')
        }

        if (callback.isRecoveryFlow && !callback.isResetPath) {
          window.history.replaceState(
            {},
            document.title,
            PASSWORD_RESET_PATH + window.location.search + window.location.hash
          )
        }

        if (callback.authError || callback.authErrorCode || callback.authErrorDescription) {
          const isExpired = callback.authErrorCode === 'otp_expired' ||
            /expired|already.?used|invalid.*(token|otp|link)/i.test(
              String(callback.authErrorDescription || '')
            )
          const friendly = isExpired
            ? 'This password-reset link has expired or was already used. Enter your email below to request a new reset link.'
            : String(callback.authErrorDescription || 'Authentication link could not be completed.')

          if (recoverySignal || recoveryPage) {
            markRecoveryFailure(friendly)
            window.history.replaceState(
              {},
              document.title,
              cleanAuthCallbackUrl({
                preserveSearch: false,
                path: PASSWORD_RESET_PATH,
              })
            )
            return
          }

          setUser(null)
          window.history.replaceState(
            {},
            document.title,
            cleanAuthCallbackUrl({ preserveSearch: true })
          )
          return
        }

        let callbackSession = null

        if (callback.accessToken && callback.refreshToken) {
          const { data, error } = await supabase.auth.setSession({
            access_token: callback.accessToken,
            refresh_token: callback.refreshToken,
          })

          if (error) {
            if (recoverySignal || callback.isResetPath) {
              markRecoveryFailure('This password-reset link could not be verified. Request a new reset email and open the newest link.')
              window.history.replaceState(
                {},
                document.title,
                cleanAuthCallbackUrl({
                  preserveSearch: false,
                  path: PASSWORD_RESET_PATH,
                })
              )
              return
            }
            console.warn('Supabase email link session restore failed:', error.message)
          } else {
            callbackSession = data?.session ?? null
          }
        } else if (callback.code) {
          const { data, error } = await supabase.auth.exchangeCodeForSession(callback.code)

          if (error) {
            if (recoverySignal || callback.isResetPath) {
              markRecoveryFailure('This password-reset link could not be verified on this device. Request a new reset email and open the newest link.')
              window.history.replaceState(
                {},
                document.title,
                cleanAuthCallbackUrl({
                  preserveSearch: false,
                  path: PASSWORD_RESET_PATH,
                })
              )
              return
            }
            console.warn('Supabase email callback exchange failed:', error.message)
          } else {
            callbackSession = data?.session ?? null
          }
        }

        const {
          data: { session: currentSession } = {},
        } = await supabase.auth.getSession()
        if (!mounted) return

        const effectiveSession = callbackSession || currentSession || null
        let effectiveUser = effectiveSession?.user ?? null
        if (effectiveUser?.id) {
          try {
            const { data: { user: freshUser } = {} } = await supabase.auth.getUser()
            if (freshUser?.id === effectiveUser.id) effectiveUser = freshUser
          } catch {}
        }

        if (recoverySignal || callback.isResetPath) {
          if (effectiveSession?.user && recoverySignal) {
            markRecoveryReady({ ...effectiveSession, user: effectiveUser })
            window.history.replaceState(
              {},
              document.title,
              cleanAuthCallbackUrl({
                preserveSearch: false,
                path: PASSWORD_RESET_PATH,
              })
            )
          } else if (callback.isResetPath && hasPasswordRecoveryMarker() && effectiveSession?.user) {
            markRecoveryReady(effectiveSession)
            window.history.replaceState(
              {},
              document.title,
              cleanAuthCallbackUrl({
                preserveSearch: false,
                path: PASSWORD_RESET_PATH,
              })
            )
          } else {
            markRecoveryFailure(
              'This reset page does not have a valid recovery session. Open the newest password-reset email link, or request a new one below.'
            )
            window.history.replaceState(
              {},
              document.title,
              cleanAuthCallbackUrl({
                preserveSearch: false,
                path: PASSWORD_RESET_PATH,
              })
            )
          }
        } else {
          setUser(effectiveUser)
          if (callback.accessToken || callback.refreshToken || callback.code) {
            window.history.replaceState(
              {},
              document.title,
              cleanAuthCallbackUrl({ preserveSearch: true })
            )
          }
        }
      } catch (error) {
        console.warn('Supabase auth callback handling failed:', String(error?.message || error))
        if (getAuthRecoveryParams(window.location).isResetPath || hasPasswordRecoveryMarker()) {
          markRecoveryFailure('We could not complete the password-recovery link. Request a new reset email and open the newest link.')
          window.history.replaceState(
            {},
            document.title,
            cleanAuthCallbackUrl({
              preserveSearch: false,
              path: PASSWORD_RESET_PATH,
            })
          )
        }
      }
    }

    finishAuthRedirect().catch((error) => {
      console.warn('Supabase auth callback finalization failed:', String(error?.message || error))
    })

    return () => {
      mounted = false
      listener.subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    let mounted = true
    const loadPublicSettings = async () => {
      try {
        const response = await fetch('/api/public-settings', { cache: 'no-store' })
        if (!response.ok) return
        const payload = await response.json()
        const value = String(payload?.website?.supportTelegramUrl || '').trim()
        if (mounted) {
          setSupportTelegramUrl(value)
          applyAppearanceToDocument(payload?.appearance || {})
        }
      } catch (error) {
        console.warn('Public settings load failed:', error)
      }
    }
    loadPublicSettings()
    return () => { mounted = false }
  }, [])

  useEffect(() => {
    if (!user) {
      setAccountSettings(DEFAULT_ACCOUNT_SETTINGS)
      setAccountSettingsReadyFor('')
      return
    }

    const next = readAccountSettings(user.id, user)
    setAccountSettings(next)
    setAccountSettingsReadyFor(user.id)
    setReaderTheme(String(next.readerTheme || 'dark'))
    setEpubFontScale(clamp(Number(next.readerFontSize) || 100, 75, 180))
  }, [user])

  useEffect(() => {
    if (!user || accountSettingsReadyFor !== user.id) return
    try {
      localStorage.setItem(ACCOUNT_SETTINGS_KEY + ':' + user.id, JSON.stringify(accountSettings))
    } catch {}
  }, [accountSettings, accountSettingsReadyFor, user])

  const handleAccountSettingsChange = (next) => {
    const normalized = {
      ...DEFAULT_ACCOUNT_SETTINGS,
      ...(next && typeof next === 'object' ? next : {}),
    }
    setAccountSettings(normalized)
    setReaderTheme(String(normalized.readerTheme || 'dark'))
    setTtsSettings((current) => ({
      ...current,
      tamilVoice: normalized.tamilVoice || current.tamilVoice,
      englishVoice: normalized.englishVoice || current.englishVoice,
    }))
    if (Number.isFinite(Number(normalized.readerFontSize))) {
      setEpubFontScale(clamp(Number(normalized.readerFontSize), 75, 180))
    }
    if (Number.isFinite(Number(normalized.readerPdfScale))) {
      setPdfScale(clamp(Number(normalized.readerPdfScale), 0.5, 2.5))
    }
    if (Number.isFinite(Number(normalized.ttsSpeed))) {
      window.dispatchEvent?.(new CustomEvent('hj-tts-speed', { detail: Number(normalized.ttsSpeed) }))
    }

    if (typeof window !== 'undefined' && user?.id) {
      try {
        localStorage.setItem(ACCOUNT_SETTINGS_KEY + ':' + user.id, JSON.stringify(normalized))
      } catch {}

      if (accountSettingsSaveTimerRef.current) clearTimeout(accountSettingsSaveTimerRef.current)

      accountSettingsSaveTimerRef.current = window.setTimeout(async () => {
        try {
          const { data: refreshedUser, error } = await supabase.auth.updateUser({
            data: {
              ...(user.user_metadata || {}),
              hj_settings: normalized,
            },
          })
          if (error) {
            console.warn('Account settings cloud sync failed:', error.message || error)
            return
          }
          if (refreshedUser?.user) setUser(refreshedUser.user)
        } catch (error) {
          console.warn('Account settings cloud sync failed:', error?.message || error)
        }
      }, 650)
    }
  }

  useEffect(() => () => {
    if (accountSettingsSaveTimerRef.current) clearTimeout(accountSettingsSaveTimerRef.current)
    if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current)
    if (mediaLoadTimerRef.current) {
      window.clearTimeout(mediaLoadTimerRef.current)
      mediaLoadTimerRef.current = null
    }
  }, [])

  const applyAccountPlayerSettings = (next) => {
    const media = getMediaElement()
    const isVideo = currentEpisode?.type === 'video'

    if (media) {
      const value = Number(isVideo ? next.videoVolume : next.audioVolume)
      const rate = Number(isVideo ? next.videoSpeed : next.audioSpeed)
      if (Number.isFinite(value)) {
        media.volume = clamp(value, 0, 1)
        setVolume(clamp(value, 0, 1))
      }
      if (Number.isFinite(rate)) {
        media.playbackRate = clamp(rate, 0.5, 2)
        setSpeed(clamp(rate, 0.5, 2))
      }
    }

    // TTS has its own persisted volume/speed. Do not feed TTS settings into
    // the normal audio/video player's shared volume state.
    const ttsVolume = Number(next.ttsVolume)
    const ttsSpeed = Number(next.ttsSpeed)
    if (Number.isFinite(ttsVolume)) {
      const safeVolume = clamp(ttsVolume, 0, 1)
      if (speechUtteranceRef.current) speechUtteranceRef.current.volume = safeVolume
      window.dispatchEvent?.(new CustomEvent('hj-tts-volume', { detail: safeVolume }))
    }
    if (Number.isFinite(ttsSpeed)) {
      const safeSpeed = clamp(ttsSpeed, 0.5, 2)
      if (speechUtteranceRef.current) speechUtteranceRef.current.rate = safeSpeed
      window.dispatchEvent?.(new CustomEvent('hj-tts-speed', { detail: safeSpeed }))
    }
  }

  useEffect(() => {
    if (!user) {
      setPurchasedStoryIds(new Set())
      setHasVipAccess(false)
      setVipAccessExpiresAt(null)
      setTemporaryContentGrants([])
      return
    }

    let mounted = true
    setHasVipAccess(false)
    setVipAccessExpiresAt(null)
    setTemporaryContentGrants([])
    const fetchVipAccess = async () => {
      try {
        const { data: { session } = {} } = await supabase.auth.getSession()
        if (!session?.access_token) {
          if (mounted) { setHasVipAccess(false); setVipAccessExpiresAt(null); setTemporaryContentGrants([]) }
          return
        }
        const response = await fetch('/api/vip-access', {
          headers: { Authorization: 'Bearer ' + session.access_token },
          credentials: 'include',
          cache: 'no-store',
        })
        const payload = await response.json().catch(() => null)
        if (mounted) {
          setHasVipAccess(response.ok && payload?.active === true)
          setVipAccessExpiresAt(response.ok && payload?.active === true ? payload?.expiresAt || null : null)
          setTemporaryContentGrants(response.ok && Array.isArray(payload?.contentGrants) ? payload.contentGrants : [])
        }
      } catch (error) {
        if (mounted) { setHasVipAccess(false); setVipAccessExpiresAt(null); setTemporaryContentGrants([]) }
        console.warn('Could not verify VIP access:', error)
      }
    }

    const fetchPurchases = async () => {
      try {
        const { data, error } = await supabase
          .from('purchases')
          .select('story_id, product_type, expires_at')
          .eq('user_id', user.id)

        if (error) {
          const message = String(error.message || '')
          if (/could not find the table|schema cache|relation .* does not exist/i.test(message)) {
            setPurchasedStoryIds(new Set())
            return
          }
          console.warn('Could not fetch purchases:', error.message)
          return
        }

        if (mounted && data) {
          const now = Date.now()
          const ids = new Set(
            data
              .filter((purchase) => {
                if (!purchase?.expires_at) return true
                const expiry = Date.parse(purchase.expires_at)
                return Number.isFinite(expiry) && expiry > now
              })
              .filter((purchase) => purchase?.story_id !== null && purchase?.story_id !== undefined)
              .map((purchase) => String(purchase.story_id))
          )
          setPurchasedStoryIds(ids)
        }
      } catch (err) {
        console.warn('Error fetching purchases:', err)
      }
    }

    const verifyReturnedPayment = async () => {
      const orderId = new URLSearchParams(window.location.search).get('cashfree_order_id')
      if (!orderId) return

      try {
        const { data: { session } = {} } = await supabase.auth.getSession()
        if (!session?.access_token) return

        const response = await fetch('/api/payments/status?order_id=' + encodeURIComponent(orderId), {
          method: 'GET',
          credentials: 'include',
          headers: { Authorization: 'Bearer ' + session.access_token },
          cache: 'no-store',
        })
        const payload = await response.json().catch(() => null)

        if (response.ok && payload?.status === 'PAID') {
          await fetchPurchases()
        }
      } catch (error) {
        console.warn('Payment verification after return failed:', error)
      } finally {
        const url = new URL(window.location.href)
        url.searchParams.delete('cashfree_order_id')
        window.history.replaceState({}, document.title, url.pathname + url.search + url.hash)
      }
    }

    const handlePaymentComplete = () => {
      fetchPurchases()
    }

    fetchVipAccess()
    window.addEventListener('focus', fetchVipAccess)
    fetchPurchases()
    verifyReturnedPayment()
    window.addEventListener('hj-payment-complete', handlePaymentComplete)

    return () => {
      mounted = false
      window.removeEventListener('hj-payment-complete', handlePaymentComplete)
      window.removeEventListener('focus', fetchVipAccess)
    }
  }, [user])

  useEffect(() => {
    if (!hasVipAccess || !vipAccessExpiresAt) return undefined
    const expiry = Date.parse(vipAccessExpiresAt)
    if (!Number.isFinite(expiry)) return undefined

    // Browser timers clamp/overflow delays above the signed 32-bit limit (~24.8 days).
    // Re-check in bounded chunks so long VIP grants do not expire immediately.
    let timer = null
    const checkExpiry = () => {
      const delay = getVipExpiryTimerDelay(expiry)
      if (delay === null) return
      if (delay <= 0) {
        setHasVipAccess(false)
        return
      }
      timer = window.setTimeout(checkExpiry, delay)
    }
    checkExpiry()
    return () => { if (timer !== null) window.clearTimeout(timer) }
  }, [hasVipAccess, vipAccessExpiresAt])

  /* =======================================================
     TELEGRAM-BACKED CONTENT (cached public catalog)
     Fetch once on mount through the five-minute Pages cache.
     A page refresh after cache expiry fetches newer content.
  ======================================================= */

  useEffect(() => {
    let mounted = true

    const load = () => {
      fetchTelegramContent()
        .then((data) => {
          if (!mounted) return
          setTelegramStories(data.stories)
          setTelegramBooks(data.books)
          setTelegramVideoStories(data.videoStories)
          setCatalogLoadWarning(false)
          setCatalogLoaded(true)
        })
        .catch((error) => {
          if (!mounted) return
          setCatalogLoadWarning(true)
          setCatalogLoaded(true)
          if (error?.message !== 'PUBLIC_CATALOG_COOLDOWN') {
            console.warn('Public story catalog temporarily unavailable.')
          }
        })
    }

    load()

    const unsubscribe = subscribeToTelegramContent(load)

    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (
      user &&
      loginOpen
    ) {
      setLoginOpen(false)
    }
  }, [
    user,
    loginOpen,
  ])

  /* =======================================================
     PARTICLE WATERMARK
  ======================================================= */

  useEffect(() => {
    const canvas =
      particleCanvasRef.current

    if (!canvas) return

    const ctx =
      canvas.getContext('2d')

    if (!ctx) return

    let width =
      window.innerWidth

    let height =
      window.innerHeight

    let animationId
    let particles = []
    let ready = false
    let scrollPhase = 0
    let lastFrameTime = 0
    const reduceWatermarkMotion =
      Boolean(accountSettings.reducedMotion || accountSettings.dataSaver) ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

    const resize = () => {
      const previousWidth = width
      const previousHeight = height

      width =
        window.innerWidth

      height =
        window.innerHeight

      const shiftX = (width - previousWidth) / 2
      const shiftY = (height - previousHeight) / 2

      if (particles.length && (shiftX || shiftY)) {
        for (const particle of particles) {
          particle.homeX += shiftX
          particle.homeY += shiftY
          particle.x += shiftX
          particle.y += shiftY
        }
      }

      const dpr = Math.min(
        window.devicePixelRatio ||
        1,
        2
      )

      canvas.width =
        width * dpr

      canvas.height =
        height * dpr

      canvas.style.width =
        `${width}px`

      canvas.style.height =
        `${height}px`

      ctx.setTransform(
        dpr,
        0,
        0,
        dpr,
        0,
        0
      )
    }

    resize()

    window.addEventListener(
      'resize',
      resize
    )

    const img =
      new Image()

    img.src =
      '/hj-groups-logo.png'

    img.onload = () => {
      const isMobile = width <= 700
      const targetWidth = isMobile
        ? Math.min(240, width * 0.78)
        : Math.min(320, width * 0.4)

      const scale =
        targetWidth /
        img.width

      const targetHeight =
        img.height *
        scale

      const sampleCanvas =
        document.createElement(
          'canvas'
        )

      sampleCanvas.width =
        targetWidth

      sampleCanvas.height =
        targetHeight

      const sctx =
        sampleCanvas.getContext(
          '2d'
        )

      if (!sctx) return

      sctx.drawImage(
        img,
        0,
        0,
        targetWidth,
        targetHeight
      )

      let data

      try {
        data =
          sctx.getImageData(
            0,
            0,
            targetWidth,
            targetHeight
          ).data
      } catch {
        return
      }

      const originX =
        width / 2 -
        targetWidth / 2

      // Keep the water-particle logo centered in the viewport on
      // both desktop and mobile. Scrolling only adds a subtle bounded
      // motion; the logo never drifts off-screen.
      const originY =
        height / 2 -
        targetHeight / 2

      const step =
        reduceWatermarkMotion
          ? 4
          : (targetWidth > 220 ? 4 : 3)

      for (
        let y = 0;
        y < targetHeight;
        y += step
      ) {
        for (
          let x = 0;
          x < targetWidth;
          x += step
        ) {
          const idx =
            (y *
              targetWidth +
              x) *
            4

          const alpha =
            data[idx + 3]

          if (alpha > 80) {
            const homeX =
              originX + x

            const homeY =
              originY + y

            particles.push({
              x: homeX,
              y: homeY,
              homeX,
              homeY,
              vx: 0,
              vy: 0,
              size:
                Math.random() *
                0.8 +
                0.6,
              r: data[idx],
              g: data[idx + 1],
              b: data[idx + 2],
            })
          }
        }
      }

      ready = true
    }

    const drawFrame = () => {
      ctx.clearRect(
        0,
        0,
        width,
        height
      )

        if (ready) {
          const mouse =
            mouseRef.current

          const dxMove =
            mouse.x -
            mouse.lastX

          const dyMove =
            mouse.y -
            mouse.lastY

          const movement =
            Math.sqrt(
              dxMove *
              dxMove +
              dyMove *
              dyMove
            )

          mouse.moving =
            movement > 0.3

          for (const particle of particles) {
            // Scroll gently animates the particle field around its
            // centered home position without moving the logo away.
            const scrollWobbleX =
              Math.cos(scrollPhase + particle.homeY * 0.008) *
              3
            const scrollWobbleY =
              Math.sin(scrollPhase + particle.homeX * 0.008) *
              3

            let targetX =
              particle.homeX +
              scrollWobbleX

            let targetY =
              particle.homeY +
              scrollWobbleY

            if (mouse.moving) {
              const dx =
                particle.homeX -
                mouse.x

              const dy =
                particle.homeY -
                mouse.y

              const distance =
                Math.sqrt(
                  dx * dx +
                  dy * dy
                )

              const radius =
                150

              if (
                distance <
                radius
              ) {
                const strength =
                  (1 -
                    distance /
                    radius) *
                  1.6

                targetX =
                  particle.homeX +
                  dx *
                  strength *
                  Math.min(
                    movement /
                    12,
                    4
                  )

                targetY =
                  particle.homeY +
                  dy *
                  strength *
                  Math.min(
                    movement /
                    12,
                    4
                  )

                targetX +=
                  dxMove *
                  Math.min(
                    movement /
                    5,
                    6
                  )

                targetY +=
                  dyMove *
                  Math.min(
                    movement /
                    5,
                    6
                  )
              }
            }

            particle.vx +=
              (targetX -
                particle.x) *
              0.03

            particle.vy +=
              (targetY -
                particle.y) *
              0.03

            particle.vx *= 0.87
            particle.vy *= 0.87

            particle.x +=
              particle.vx

            particle.y +=
              particle.vy

            ctx.beginPath()

            ctx.arc(
              particle.x,
              particle.y,
              particle.size,
              0,
              Math.PI *
              2
            )

            ctx.fillStyle =
              `rgba(${particle.r},${particle.g},${particle.b},0.80)`

            ctx.fill()
          }

          mouse.lastX +=
            (mouse.x -
              mouse.lastX) *
            0.25

          mouse.lastY +=
            (mouse.y -
              mouse.lastY) *
            0.25
        }

    }

    const animate = (timestamp = 0) => {
      if (document.hidden) {
        animationId = requestAnimationFrame(animate)
        return
      }

      if (timestamp - lastFrameTime < 32) {
        animationId = requestAnimationFrame(animate)
        return
      }

      lastFrameTime = timestamp
      drawFrame()

      animationId = requestAnimationFrame(animate)
    }

    const handleScroll = () => {
      // Bounded phase shift: scrolling moves the particles subtly while
      // preserving the centered logo position.
      scrollPhase =
        Math.min(80, Math.max(-80, window.scrollY * 0.008))
    }

    const setPointerPosition = (x, y) => {
      mouseRef.current.x = x
      mouseRef.current.y = y
    }

    const handlePointerMove = (event) => {
      setPointerPosition(
        event.clientX,
        event.clientY
      )
    }

    const handleTouchMove = (event) => {
      const touch = event.touches?.[0]
      if (!touch) return
      setPointerPosition(
        touch.clientX,
        touch.clientY
      )
    }

    window.addEventListener(
      'pointermove',
      handlePointerMove,
      { passive: true }
    )

    window.addEventListener(
      'touchmove',
      handleTouchMove,
      { passive: true }
    )

    window.addEventListener(
      'scroll',
      handleScroll,
      { passive: true }
    )

    handleScroll()
    if (reduceWatermarkMotion) {
      drawFrame()
    } else {
      animate()
    }

    return () => {
      cancelAnimationFrame(
        animationId
      )

      window.removeEventListener(
        'resize',
        resize
      )

      window.removeEventListener(
        'pointermove',
        handlePointerMove
      )

      window.removeEventListener(
        'touchmove',
        handleTouchMove
      )

      window.removeEventListener(
        'scroll',
        handleScroll
      )
    }
  }, [accountSettings.dataSaver, accountSettings.reducedMotion])

  /* =======================================================
     ACCESS CONTROL
  ======================================================= */

  const canAccessContent = (
    item,
    adsKey,
    storyId,
    contentType = ''
  ) => {
    // Upload-selected Access Types are primary. Global preview limits are secondary.
    if (isEpisodePreviewFree(item, contentAccessSettings)) return true

    // Protected books require a server-verified entitlement before the reader
    // receives the full document bytes. Client-only page gating cannot prevent extraction.

    return canAccess(item, {
      isAdmin,
      loggedIn,
      unlockedAds,
      adsKey,
      purchasedStoryIds,
      storyId,
      hasVipAccess,
      temporaryContentGrants,
      contentType,
    })
  }

  const getEpisodeAccessLabel = (
    episode
  ) =>
    accessLabel(episode, {
      isAdmin,
      hasVipAccess,
    })

  const startShortenerUnlock = async () => {
    const pending = pendingUnlockRef.current
    if (!pending?.item?.id || !pending?.contentType) {
      throw new Error('Unlock target is unavailable.')
    }

    const { data: { session } = {} } = await supabase.auth.getSession()
    if (!session?.access_token) {
      setLoginOpen(true)
      throw new Error('Please log in before starting an ad unlock.')
    }

    void trackUserActivity('shortener_unlock_started', {
      story_id: pending.item?.story_id ?? pending.item?.storyId ?? pending.storyId ?? null,
      episode_id: pending.contentType === 'audio' ? pending.item?.id : null,
      video_episode_id: pending.contentType === 'video' ? pending.item?.id : null,
      book_id: pending.contentType === 'book' ? pending.item?.id : null,
      access_type: 'ads',
      metadata: { provider: 'shortener', content_type: pending.contentType },
    })

    const returnPath =
      window.location.pathname +
      window.location.search +
      window.location.hash

    const response = await fetch('/api/shortener/start', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + session.access_token,
      },
      body: JSON.stringify({
        contentType: pending.contentType,
        contentId: pending.item.id,
        returnPath,
      }),
    })

    let payload = null
    try { payload = await response.json() } catch {}

    if (!response.ok) {
      const message = String(payload?.error || 'Ad unlock is temporarily unavailable.')
      throw new Error(message)
    }

    // The server is authoritative. If access was already granted through an
    // active temporary entitlement, purchase, or admin access, do not send the
    // user through the shortener again.
    if (payload?.alreadyGranted) {
      pendingUnlockRef.current = null
      setAdUnlockPreview(null)
      setAdProviderOptions([])
      setAdModalOpen(false)
      pending.onGranted?.()
      return
    }

    if (!payload?.shortUrl) {
      throw new Error('Ad unlock is temporarily unavailable.')
    }

    pendingUnlockRef.current = {
      ...pending,
      provider: payload.provider,
    }

    setAdModalOpen(false)
    window.location.assign(payload.shortUrl)
  }

  const startRewardedAdUnlock = async () => {
    const pending = pendingUnlockRef.current
    if (!pending?.item?.id || !pending?.contentType) throw new Error('Unlock target is unavailable.')

    const { data: { session } = {} } = await supabase.auth.getSession()
    if (!session?.access_token) {
      setLoginOpen(true)
      throw new Error('Please log in before starting an Ads unlock.')
    }

    const response = await fetch('/api/ads/start', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + session.access_token,
      },
      body: JSON.stringify({
        contentType: pending.contentType,
        contentId: pending.item.id,
      }),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) throw new Error(String(payload?.error || 'Rewarded Ads are temporarily unavailable.'))

    if (payload?.alreadyGranted) {
      pendingUnlockRef.current = null
      setAdUnlockPreview(null)
      setAdProviderOptions([])
      setAdModalOpen(false)
      pending.onGranted?.()
      return
    }

    void trackUserActivity('ad_unlock_started', {
      story_id: pending.item?.story_id ?? pending.item?.storyId ?? pending.storyId ?? payload?.storyId ?? null,
      episode_id: pending.contentType === 'audio' ? pending.item?.id : null,
      video_episode_id: pending.contentType === 'video' ? pending.item?.id : null,
      access_type: 'ads',
      metadata: { provider: payload?.provider || 'google', content_type: pending.contentType },
    })

    setAdModalOpen(false)
    try {
      await showRewardedAd({
        adUnitPath: payload.rewardedAdUnitId,
        onGranted: async () => {
          const completion = await fetch('/api/ads/complete', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + session.access_token,
            },
            body: JSON.stringify({ token: payload.token }),
          })
          const completed = await completion.json().catch(() => null)
          if (!completion.ok || !completed?.ok || !completed?.expiresAt) {
            throw new Error(String(completed?.error || 'Ads completion could not be verified.'))
          }

          void trackUserActivity('ad_unlock_completed', {
            story_id: completed?.storyId ?? null,
            episode_id: completed?.contentType === 'audio' ? completed?.contentId ?? null : null,
            video_episode_id: completed?.contentType === 'video' ? completed?.contentId ?? null : null,
            access_type: 'ads',
            metadata: { provider: payload?.provider || 'google' },
          }, `ad-complete:${completed?.contentType}:${completed?.contentId}:${completed?.expiresAt}`)

          cacheServerAdUnlock({
            content_type: completed.contentType,
            content_id: completed.contentId,
            expiresAt: completed.expiresAt,
            storyId: completed.storyId,
            episodeNumber: completed.episodeNumber,
            episodeNumbers: completed.episodeNumbers,
            unlockStartEpisode: completed.unlockStartEpisode,
            unlockEndEpisode: completed.unlockEndEpisode,
          })

          pendingUnlockRef.current = null
          setAdUnlockPreview(null)
          setAdProviderOptions([])
          setUnlockedAds(loadUnlockedAds())
          pending.onGranted?.()
        },
      })
    } catch (error) {
      setAdModalOpen(false)
      throw error
    }
  }

  const handleProviderUnlock = async (provider) => {
    try {
      if (provider === 'ads') {
        await startRewardedAdUnlock()
      } else {
        await startShortenerUnlock()
      }
    } catch (error) {
      const message = String(error?.message || '')
      const pending = pendingUnlockRef.current
      if (
        provider === 'ads' &&
        pending?.item?.id &&
        !/log in|authentication/i.test(message)
      ) {
        setAdProviderOptions((current) => current.map((option) => (
          option.provider === 'ads'
            ? {
                ...option,
                available: false,
                unavailableReason: 'Temporarily unavailable',
              }
            : option
        )))
        setAdUnlockPreview(null)
        setAdModalOpen(true)
        return
      }
      throw error
    }
  }

  const loadAdUnlockPreview = async (item, resolvedContentType, onGranted) => {
    try {
      const { data: { session } = {} } = await supabase.auth.getSession()
      if (!session?.access_token || !item?.id) return

      const request = (path) => fetch(path, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + session.access_token,
        },
        body: JSON.stringify({
          contentType: resolvedContentType,
          contentId: item.id,
        }),
        cache: 'no-store',
      })

      const [adsResponse, shortenerResponse] = await Promise.all([
        request('/api/ads/preview'),
        request('/api/shortener/preview'),
      ])
      const [adsPayload, shortenerPayload] = await Promise.all([
        adsResponse.json().catch(() => null),
        shortenerResponse.json().catch(() => null),
      ])

      const pending = pendingUnlockRef.current
      if (!pending || pending.item?.id !== item.id || pending.contentType !== resolvedContentType) return

      const options = []
      if (adsResponse.ok && adsPayload?.ok && !adsPayload.alreadyGranted) {
        options.push({
          provider: 'ads',
          icon: '📺',
          label: 'Watch Ad',
          unlockCount: adsPayload.unlockCount,
          unlockStartEpisode: adsPayload.unlockStartEpisode,
          unlockEndEpisode: adsPayload.unlockEndEpisode,
          available: true,
          preview: adsPayload,
        })
      }
      if (shortenerResponse.ok && shortenerPayload?.ok && !shortenerPayload.alreadyGranted) {
        options.push({
          provider: 'shortener',
          icon: '🔗',
          label: 'Complete Shortener',
          unlockCount: shortenerPayload.unlockCount,
          unlockStartEpisode: shortenerPayload.unlockStartEpisode,
          unlockEndEpisode: shortenerPayload.unlockEndEpisode,
          available: true,
          preview: shortenerPayload,
        })
      }

      if (adsPayload?.alreadyGranted || shortenerPayload?.alreadyGranted) {
        pendingUnlockRef.current = null
        setAdUnlockPreview(null)
        setAdProviderOptions([])
        setAdModalOpen(false)
        onGranted?.()
        return
      }

      setAdProviderOptions(options)
      setAdUnlockPreview(options[0]?.preview || null)
      if (!options.length) {
        pendingUnlockRef.current = null
        setAdModalOpen(false)
        window.alert('No unlock provider is currently available for this content.')
      }
    } catch {
      setAdProviderOptions([])
    }
  }

  const requestAccess = (
    item,
    adsKey,
    onGranted,
    storyId,
    contentType
  ) => {
    if (canAccessContent(item, adsKey, storyId)) {
      onGranted()
      return
    }

    if (item.available === false) {
      alert('This content is coming soon.')
      return
    }

    const types = resolveAccessType(item)
    const requiresPaidAccess =
      types.includes('vip') ||
      types.includes('premium')

    // Ads is a valid alternate path for mixed access items such as
    // ["premium", "ads"]. Show the ad unlock flow before the paid-only gate.
    if (types.includes('ads')) {
      if (!loggedIn) {
        alert('Please log in to unlock this content with an ad.')
        setLoginOpen(true)
        return
      }

      const resolvedContentType = contentType || (
        item?.type === 'video'
          ? 'video'
          : (item?.type === 'pdf' || item?.type === 'epub' ? 'book' : 'audio')
      )

      pendingUnlockRef.current = {
        item,
        adsKey,
        onGranted,
        contentType: resolvedContentType,
      }
      setAdUnlockPreview(null)
      setAdModalOpen(true)
      void loadAdUnlockPreview(item, resolvedContentType, onGranted)
      return
    }

    if (requiresPaidAccess) {
      if (!loggedIn) {
        alert('Please log in to access Premium/VIP content.')
        setLoginOpen(true)
        return
      }

      // Reuse the existing story-level purchases table. Premium/VIP episode
      // access is fulfilled by purchasing the parent story for lifetime access.
      const parentStoryId = Number(storyId)
      if (Number.isInteger(parentStoryId) && parentStoryId > 0 && types.includes('premium')) {
        setPaymentTarget({
          storyId: parentStoryId,
          title: item?.storyTitle || currentStory?.title || 'this story',
          onSuccess: () => {
            window.dispatchEvent(new CustomEvent('hj-payment-complete'))
          },
        })
        return
      }

      alert(
        types.includes('vip')
          ? 'This is VIP content. VIP access or a purchase is required.'
          : 'This is Premium content. Premium access is required.'
      )
      return
    }

    alert('This content is locked.')
  }

  const handleAdCancel =
    () => {
      pendingUnlockRef.current =
        null
      setAdUnlockPreview(null)
      setAdProviderOptions([])
      setAdModalOpen(false)
    }

  /* =======================================================
     MEDIA PLAYER
  ======================================================= */

  const getMediaElement =
    () =>
      currentEpisode?.type ===
        'video'
        ? videoRef.current
        : audioRef.current


  // Detach the outgoing source before changing currentEpisode. Otherwise a
  // queued timeupdate from episode N can be attributed to episode N+1 and
  // persist N's playhead under N+1's resume key during async source resolution.
  const detachOutgoingMediaForEpisodeSwitch = ({ preserveSource = false } = {}) => {
    const outgoing = getMediaElement()
    if (outgoing) {
      try {
        outgoing.pause()
        try { outgoing.currentTime = 0 } catch {}
        // Keep the outgoing media resource attached while an accessible audio
        // next-track source is resolving. Removing src + load() here tears down
        // the browser Media Session and Android dismisses its notification.
        if (!preserveSource) {
          outgoing.removeAttribute('src')
          outgoing.load()
        }
      } catch {}
    }
    setIsPlaying(false)
    setCurrentTime(0)
    setDuration(0)
  }

  // Emit a privacy-safe playback snapshot for the in-app support report.
  // Never include Telegram access hashes, tickets, auth headers, or URL query strings.
  const emitPlaybackDiagnostic = (eventName, media = getMediaElement(), extra = {}) => {
    if (typeof window === 'undefined') return
    const playbackContext = analyticsCurrentMediaRef.current || {}
    const episode = playbackContext.episode || currentEpisode || {}
    const story = playbackContext.story || currentStory || {}
    const sourceMapping = episode.telegram_source_mapping && typeof episode.telegram_source_mapping === 'object'
      ? episode.telegram_source_mapping
      : episode.source_mapping && typeof episode.source_mapping === 'object'
        ? episode.source_mapping
        : {}
    const mediaUrl = String(media?.currentSrc || media?.src || currentMediaSrc || '')
    const mediaPath = (() => {
      try {
        return new URL(mediaUrl, window.location.href).pathname
      } catch {
        return mediaUrl.split('?')[0].slice(0, 300)
      }
    })()
    const buffered = []
    try {
      for (let index = 0; media?.buffered && index < media.buffered.length && index < 4; index += 1) {
        buffered.push({
          start: Number(media.buffered.start(index).toFixed(2)),
          end: Number(media.buffered.end(index).toFixed(2)),
        })
      }
    } catch {}

    const mediaResourceTiming = (() => {
      try {
        if (typeof performance === 'undefined') return null
        return getMediaResourceDiagnostics(performance.getEntriesByName(mediaUrl))
      } catch {
        return null
      }
    })()
    const requestId = mediaResourceTiming?.requestId || null
    const playbackTraceId = (() => {
      try {
        return new URL(mediaUrl, window.location.href).searchParams.get('hj_trace_id') || null
      } catch {
        return null
      }
    })()
    // The browser catalog intentionally omits server-only access hashes. Preserve unknown as null,
    // rather than reporting false (which would incorrectly imply the server mapping lacks a hash).
    const sourceMetadataValue = episode.telegram_source_access_hash ?? episode.telegramSourceAccessHash ?? sourceMapping.access_hash
    // Never include the Telegram access-hash value, MTProto session, media ticket, or auth token.
    const detail = {
      ...extra,
      requestId,
      mediaTicket: mediaTicketDiagnosticRef.current,
      mediaResponseStatus: mediaResourceTiming?.responseStatus ?? null,
      mediaTransferSize: mediaResourceTiming?.transferSize ?? null,
      mediaEncodedBodySize: mediaResourceTiming?.encodedBodySize ?? null,
      playbackTraceId,
      event: String(eventName || 'unknown').slice(0, 40),
      at: new Date().toISOString(),
      storyId: story.id ?? story.story_id ?? story.storyId ?? episode.story_id ?? episode.storyId ?? currentStory?.id ?? currentStory?.story_id ?? currentStory?.storyId ?? null,
      storyTitle: String(story.title || story.name || episode.storyTitle || episode.story_title || currentStory?.title || currentStory?.name || '').slice(0, 120),
      episodeId: episode.id ?? episode.episode_id ?? currentEpisode?.id ?? currentEpisode?.episode_id ?? null,
      episodeNumber: episode.number ?? episode.episode_number ?? episode.episodeNumber ?? currentEpisode?.number ?? currentEpisode?.episode_number ?? currentEpisode?.episodeNumber ?? null,
      episodeTitle: String(episode.title || episode.episode_title || '').slice(0, 160),
      telegramMessageId: episode.telegram_message_id ?? episode.telegramMessageId ?? episode.telegram_source_message_id ?? episode.source_message_id ?? sourceMapping.message_id ?? sourceMapping.telegram_message_id ?? currentEpisode?.telegram_message_id ?? currentEpisode?.telegramMessageId ?? null,
      sourcePeerId: episode.telegram_source_peer_id ?? episode.telegramSourcePeerId ?? episode.source_peer_id ?? episode.telegram_channel_id ?? episode.channel_id ?? sourceMapping.peer_id ?? sourceMapping.source_peer_id ?? sourceMapping.channel_id ?? currentEpisode?.telegram_source_peer_id ?? currentEpisode?.telegramSourcePeerId ?? null,
      sourceDocumentId: episode.telegram_source_document_id ?? episode.telegramSourceDocumentId ?? episode.telegram_document_id ?? episode.document_id ?? sourceMapping.document_id ?? sourceMapping.telegram_source_document_id ?? null,
      sourceFileSize: episode.telegram_source_file_size ?? episode.telegramSourceFileSize ?? episode.telegram_file_size ?? episode.file_size ?? episode.fileSize ?? sourceMapping.file_size ?? null,
      sourceMimeType: episode.telegram_source_mime_type ?? episode.telegramSourceMimeType ?? episode.telegram_mime_type ?? episode.mime_type ?? episode.mimeType ?? sourceMapping.mime_type ?? null,
      sourceFileName: episode.telegram_source_file_name ?? episode.telegramSourceFileName ?? episode.telegram_file_name ?? episode.file_name ?? episode.fileName ?? sourceMapping.file_name ?? null,
      sourceFileUniqueId: episode.telegram_source_file_unique_id ?? episode.telegramSourceFileUniqueId ?? episode.telegram_file_unique_id ?? sourceMapping.file_unique_id ?? sourceMapping.telegram_source_file_unique_id ?? null,
      sourceMappingStatus: episode.telegram_source_mapping_status ?? episode.source_mapping_status ?? sourceMapping.status ?? null,
      sourceMappingUpdatedAt: episode.telegram_source_mapped_at ?? episode.source_mapping_updated_at ?? sourceMapping.updated_at ?? sourceMapping.created_at ?? null,
      sourceMappingError: episode.telegram_source_mapping_error ?? sourceMapping.error ?? null,
      sourceAccessHashPresent: sourceMetadataValue == null ? null : Boolean(sourceMetadataValue),
      mediaType: episode.type || null,
      accessType: episode.accessType ?? episode.access_type ?? null,
      mediaPath,
      mediaErrorCode: media?.error?.code ?? null,
      mediaErrorMessage: String(media?.error?.message || '').slice(0, 240),
      networkState: media?.networkState ?? null,
      readyState: media?.readyState ?? null,
      paused: typeof media?.paused === 'boolean' ? media.paused : null,
      ended: typeof media?.ended === 'boolean' ? media.ended : null,
      currentTime: Number.isFinite(Number(media?.currentTime)) ? Number(media.currentTime.toFixed(2)) : null,
      duration: Number.isFinite(Number(media?.duration)) ? Number(media.duration.toFixed(2)) : null,
      buffered,
      online: typeof navigator !== 'undefined' ? navigator.onLine : null,
      visibility: typeof document !== 'undefined' ? document.visibilityState : null,
    }
    window.dispatchEvent(new CustomEvent('hj-playback-diagnostic', { detail }))
  }

  const mediaStallTimerRef = useRef(null)
  const mediaStallSnapshotRef = useRef(null)

  const clearMediaStallWatch = () => {
    if (mediaStallTimerRef.current) {
      window.clearTimeout(mediaStallTimerRef.current)
      mediaStallTimerRef.current = null
    }
    mediaStallSnapshotRef.current = null
  }

  const handleMediaDiagnostic = (event) => {
    const media = event?.currentTarget || getMediaElement()
    if (!media || media !== getMediaElement()) return
    const eventName = event?.type || 'media_event'
    // Ignore queued events from a source that has already been detached or replaced.
    if (!isCurrentMediaSource(media, currentMediaSrc, window.location.href)) return
    // The browser's `waiting`/`stalled` events are transient buffering signals, not errors.
    // Keep them out of support error snapshots; genuine media errors are handled
    // separately by handleMediaError with the browser's MediaError code.
    if (eventName !== 'stalled' && eventName !== 'waiting') {
      emitPlaybackDiagnostic(eventName, media)
    }

    if (eventName === 'playing') {
      mediaSessionTransitionRef.current = false
      mediaPauseStartedAtRef.current = 0
      const episodeKey = `${currentStory?.id ?? ''}:${currentEpisode?.id ?? currentEpisode?.number ?? ''}`
      const priorRecovery = mediaRecoveryRef.current
      mediaRecoveryRef.current = {
        source: currentMediaSrc,
        attempts: priorRecovery.episodeKey === episodeKey ? Number(priorRecovery.attempts) || 0 : 0,
        episodeKey,
        previouslyPlayable: true,
      }
    }
    if (eventName === 'playing' || eventName === 'canplay' || eventName === 'timeupdate') {
      clearMediaStallWatch()
      clearMediaLoadingNotice()
      return
    }

    if (eventName !== 'stalled' && eventName !== 'waiting') return
    clearMediaStallWatch()
    const snapshot = {
      media,
      currentTime: Number(media.currentTime) || 0,
      episodeId: currentEpisode?.id ?? currentEpisode?.number ?? null,
    }
    mediaStallSnapshotRef.current = snapshot
    const timerId = window.setTimeout(() => {
      if (mediaStallTimerRef.current !== timerId) return
      mediaStallTimerRef.current = null
      const latest = mediaStallSnapshotRef.current
      if (!latest || latest.media !== getMediaElement() || latest.episodeId !== (currentEpisode?.id ?? currentEpisode?.number ?? null)) return
      const stillStalled = !media.paused &&
        media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA &&
        Math.abs((Number(media.currentTime) || 0) - latest.currentTime) < 0.25
      if (!stillStalled) return
      showMediaLoadingNotice('Connection is slow. Buffering audio…')
      // Ask the current media element to resume when data becomes available;
      // do not reload the Telegram stream or discard its current Range position.
      if (media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        media.play?.().catch?.(() => {})
      }
    }, 12000)
    mediaStallTimerRef.current = timerId
  }

  const getMediaListenerIdentity = () => {
    if (typeof window === 'undefined') return ''
    if (anonymousListenerIdRef.current) return anonymousListenerIdRef.current
    try {
      const key = 'hj_media_listener_id_v1'
      const existing = window.localStorage.getItem(key)
      if (existing) {
        anonymousListenerIdRef.current = existing
        return existing
      }
      const created = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : 'anon-' + window.location.origin + '-' + window.navigator.userAgent
      window.localStorage.setItem(key, created)
      anonymousListenerIdRef.current = created
      return created
    } catch {
      if (!anonymousListenerIdRef.current) {
        anonymousListenerIdRef.current = typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : 'anon-' + window.location.origin + '-' + window.navigator.userAgent
      }
      return anonymousListenerIdRef.current
    }
  }

  const stopMediaListener = async ({ invalidatePending = true } = {}) => {
    if (invalidatePending) mediaListenerStartRunRef.current += 1
    if (mediaListenerHeartbeatRef.current) {
      window.clearInterval(mediaListenerHeartbeatRef.current)
      mediaListenerHeartbeatRef.current = null
    }

    const session = mediaListenerSessionRef.current
    mediaListenerSessionRef.current = null
    if (!session?.sessionId || !session?.kind || !session?.messageId) return

    try {
      const url = new URL(STREAMING_SERVER_URL + '/listener/end')
      url.searchParams.set('kind', session.kind)
      url.searchParams.set('messageId', String(session.messageId))
      url.searchParams.set('sessionId', session.sessionId)
      const listenerId = session.listenerId || getMediaListenerIdentity()
      if (listenerId) url.searchParams.set('listenerId', listenerId)
      if (session.sourcePeerId) url.searchParams.set('source_peer_id', session.sourcePeerId)
      await fetch(url.toString(), { method: 'POST', cache: 'no-store' })
    } catch (error) {
      console.warn('Media listener end failed:', error)
    }
  }

  const withMediaListenerIdentity = (source) => {
    const listenerId = getMediaListenerIdentity()
    if (!listenerId || !source) return source
    try {
      const url = new URL(String(source))
      url.searchParams.set('listener_id', listenerId)
      return url.toString()
    } catch {
      return source
    }
  }

  const withPlaybackTraceIdentity = (source) => {
    if (!source) return source
    try {
      const url = new URL(String(source))
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return source
      const playbackTraceId = window.crypto?.randomUUID?.()
      if (!playbackTraceId) return source
      url.searchParams.set('hj_trace_id', playbackTraceId)
      return url.toString()
    } catch {
      return source
    }
  }

  const startMediaListener = async (durationSeconds = 0, options = {}) => {
    const startRunId = ++mediaListenerStartRunRef.current
    const episode = options.item || currentEpisode
    const sourceUrl = options.sourceUrl || currentMediaSrc
    if (!(episode?.telegram_message_id || episode?.telegramMessageId) || !STREAMING_SERVER_URL) return

    const kind = options.kind || (episode.type === 'video' ? 'video' : ['pdf', 'epub'].includes(String(episode.type || '').toLowerCase()) ? 'document' : 'audio')
    const messageId = Number(episode.telegram_message_id ?? episode.telegramMessageId)
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return

    await stopMediaListener({ invalidatePending: false })
    if (mediaListenerStartRunRef.current !== startRunId) return false

    try {
      const url = new URL(STREAMING_SERVER_URL + '/listener/start')
      url.searchParams.set('kind', kind)
      url.searchParams.set('messageId', String(messageId))
      const numericDurationSeconds = Number(durationSeconds)
      if (Number.isFinite(numericDurationSeconds) && numericDurationSeconds > 0) {
        const durationMs = Math.round(Math.min(numericDurationSeconds, 24 * 60 * 60) * 1000)
        if (durationMs > 0) url.searchParams.set('durationMs', String(durationMs))
      }

      let ticket = ''
      let sourcePeerId = ''
      try {
        const mediaUrl = new URL(String(sourceUrl || ''))
        ticket = String(mediaUrl.searchParams.get('ticket') || '')
        sourcePeerId = String(mediaUrl.searchParams.get('source_peer_id') || '')
      } catch {}

      const listenerId = getMediaListenerIdentity()
      if (listenerId) url.searchParams.set('listenerId', listenerId)
      if (ticket) url.searchParams.set('ticket', ticket)
      if (sourcePeerId) url.searchParams.set('source_peer_id', sourcePeerId)

      const response = await fetch(url.toString(), {
        method: 'POST',
        cache: 'no-store',
      })
      const payload = await response.json().catch(() => null)
      if (mediaListenerStartRunRef.current !== startRunId) {
        if (payload?.sessionId) {
          const endUrl = new URL(STREAMING_SERVER_URL + '/listener/end')
          endUrl.searchParams.set('kind', kind)
          endUrl.searchParams.set('messageId', String(messageId))
          endUrl.searchParams.set('sessionId', String(payload.sessionId))
          if (listenerId) endUrl.searchParams.set('listenerId', listenerId)
          if (sourcePeerId) endUrl.searchParams.set('source_peer_id', sourcePeerId)
          await fetch(endUrl.toString(), { method: 'POST', cache: 'no-store' }).catch(() => {})
        }
        return false
      }
      if (!response.ok || !payload?.sessionId) {
        console.warn('Media listener start failed:', payload?.error || response.status)
        if (response.status === 429) {
          const retryAfter = Math.max(1, Number(payload?.retryAfter) || 60)
          if (kind === 'document') teardownReaderRef.current()
          else {
            const media = getMediaElement()
            if (media && !media.paused) media.pause()
          }
          alert('Playback limit reached for this network/device. Please wait ' + retryAfter + ' seconds and try again.')
        }
        return false
      }

      mediaListenerSessionRef.current = {
        sessionId: String(payload.sessionId),
        kind,
        messageId,
        ticket,
        listenerId,
        sourcePeerId,
      }

      mediaListenerHeartbeatRef.current = window.setInterval(() => {
        const session = mediaListenerSessionRef.current
        if (!session?.sessionId) return

        const heartbeatUrl = new URL(STREAMING_SERVER_URL + '/listener/heartbeat')
        heartbeatUrl.searchParams.set('kind', session.kind)
        heartbeatUrl.searchParams.set('messageId', String(session.messageId))
        heartbeatUrl.searchParams.set('sessionId', session.sessionId)
        if (session.listenerId) heartbeatUrl.searchParams.set('listenerId', session.listenerId)
        if (session.sourcePeerId) heartbeatUrl.searchParams.set('source_peer_id', session.sourcePeerId)

        void fetch(heartbeatUrl.toString(), {
          method: 'POST',
          cache: 'no-store',
        }).then(async (heartbeatResponse) => {
          if (heartbeatResponse.status === 429 || heartbeatResponse.status === 410) {
            const heartbeatPayload = await heartbeatResponse.json().catch(() => null)
            const retryAfter = heartbeatResponse.status === 429
              ? Math.max(1, Number(heartbeatPayload?.retryAfter) || 60)
              : 0
            await stopMediaListener()
            if (session.kind === 'document') teardownReaderRef.current()
            else {
              const media = getMediaElement()
              if (media && !media.paused) media.pause()
            }
            alert(retryAfter
              ? 'Playback temporarily paused. Please retry in ' + retryAfter + ' seconds.'
              : 'Playback session expired. Reopen the content to continue.')
          }
        }).catch((error) => {
          console.warn('Media listener heartbeat failed:', error)
        })
      }, 45_000)
      return true
    } catch (error) {
      console.warn('Media listener start failed:', error)
    }
  }

  const playMedia =
    async () => {
      const media =
        getMediaElement()

      if (!media) return

      // A play() promise can reject after a newer episode has replaced this source.
      // Keep the request scoped to the media/source/episode that initiated it.
      const playbackSource = currentMediaSrc
      const playbackEpisode = currentEpisode
      const isPlaybackRequestCurrent = () => (
        media === getMediaElement() &&
        playbackSource === currentMediaSrc &&
        playbackEpisode === currentEpisode
      )

      const adsKey =
        currentEpisode &&
          currentStory
          ? adsKeyFor(
            currentEpisode.type ===
              'video'
              ? 'video-episode'
              : 'episode',
            currentStory.id,
            currentEpisode.number
          )
          : undefined

      if (
        !canAccessContent(
          currentEpisode,
          adsKey,
          currentStory?.id
          )
      ) {
        return
      }

      const pausedForMs = mediaPauseStartedAtRef.current > 0
        ? Math.max(0, getPlaybackClockNow() - mediaPauseStartedAtRef.current)
        : 0
      const errorCode = Number(media.error?.code || 0)
      if (shouldReconnectMediaStream(errorCode, pausedForMs, mediaRecoveryRef.current.source === currentMediaSrc ? mediaRecoveryRef.current.attempts : 0)) {
        const source = currentMediaSrc
        if (mediaRecoveryRef.current.source !== source) {
          mediaRecoveryRef.current = { source, attempts: 0 }
        }
        if (mediaRecoveryRef.current.attempts >= 1) {
          showMediaLoadingNotice('The stream could not reconnect. Reopen this episode and try again.')
          return
        }
        mediaRecoveryRef.current.attempts += 1
        let resumeAt = Number(media.currentTime) || 0
        if (!resumeAt && currentEpisode) {
          try {
            const saved = Number(localStorage.getItem(getMediaPositionKey({
              ...currentEpisode,
              storyId: currentStory?.id,
            })))
            if (Number.isFinite(saved) && saved > 0) resumeAt = saved
          } catch {}
        }
        showMediaLoadingNotice('Reconnecting the stream from your last position…')
        const restorePlayback = () => {
          if (source !== currentMediaSrc || media !== getMediaElement()) return
          const mediaDuration = Number(media.duration)
          if (resumeAt > 0 && (!Number.isFinite(mediaDuration) || resumeAt < mediaDuration)) {
            try { media.currentTime = resumeAt } catch {}
          }
          mediaPauseStartedAtRef.current = 0
          try {
            Promise.resolve(media.play()).then(() => {
              if (source !== currentMediaSrc || media !== getMediaElement()) return
              setIsPlaying(true)
              clearMediaLoadingNotice()
            }).catch((error) => {
              if (source !== currentMediaSrc) return
              emitPlaybackDiagnostic('resume_reconnect_failed', media, {
                errorName: String(error?.name || 'Error').slice(0, 80),
                errorMessage: String(error?.message || error || 'Stream reconnect failed').slice(0, 200),
                recovery: 'single_range_reconnect',
              })
              setIsPlaying(false)
              showMediaLoadingNotice('Reconnection failed. Reopen this episode to try again.')
            })
          } catch {
            setIsPlaying(false)
            showMediaLoadingNotice('Reconnection failed. Reopen this episode to try again.')
          }
        }
        media.addEventListener('loadedmetadata', restorePlayback, { once: true })
        try {
          media.load()
        } catch {
          media.removeEventListener('loadedmetadata', restorePlayback)
          showMediaLoadingNotice('Unable to restart the stream. Reopen this episode to try again.')
        }
        return
      }

      if (isReading) {
        // Existing TTS lifecycle helper is declared in the reader section below.
        // eslint-disable-next-line react-hooks/immutability
        stopReadAloud()
      }

      setActivePlayerKind(
        'episode'
      )

      try {
        media.volume =
          volume

        media.playbackRate =
          speed

        await media.play()

        if (!isPlaybackRequestCurrent()) return
        setIsPlaying(true)
      } catch (error) {
        if (!isPlaybackRequestCurrent()) return
        emitPlaybackDiagnostic('play_rejected', media, {
          errorName: String(error?.name || 'Error').slice(0, 80),
          errorMessage: String(error?.message || error || 'Media play was rejected').slice(0, 240),
        })
        setIsPlaying(false)
      }
    }

  const togglePlay =
    () => {
      const media =
        getMediaElement()

      if (!media) return

      if (isPlaying) {
        mediaSessionTransitionRef.current = false
        mediaUserPausedRef.current = true
        pendingMediaStartRef.current = null
        media.pause()
        setIsPlaying(false)
      } else {
        mediaUserPausedRef.current = false
        playMedia()
      }
    }

  const retryPendingMediaStart = useCallback(() => {
    const pending = pendingMediaStartRef.current
    if (!pending) return
    if (
      pending.runId !== mediaResolveRunRef.current ||
      mediaUserPausedRef.current ||
      audioRef.current !== pending.media
    ) {
      pendingMediaStartRef.current = null
      return
    }
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    try {
      Promise.resolve(pending.media.play()).then(() => {
        if (pendingMediaStartRef.current !== pending) return
        pendingMediaStartRef.current = null
        setIsPlaying(true)
      }).catch(() => {
        // Keep the pending intent. A later visibility/pageshow/focus event retries it.
      })
    } catch {
      // Keep the pending intent for the next foreground lifecycle event.
    }
  }, [])

  const loadAndPlay = (episode, story = currentStory, runId = mediaResolveRunRef.current, { autoplay = true, restorePosition = 0 } = {}) => {
    if (mediaLoadTimerRef.current) {
      window.clearTimeout(mediaLoadTimerRef.current)
    }

    const timerId = window.setTimeout(() => {
      if (mediaLoadTimerRef.current !== timerId) return
      mediaLoadTimerRef.current = null
      // A newer episode selection or player close invalidates this delayed start.
      if (runId !== mediaResolveRunRef.current) return
      const media = episode.type === 'video' ? videoRef.current : audioRef.current
      if (!media) {
        clearMediaLoadingNotice()
        return setIsPlaying(false)
      }
      const adsKey = story ? adsKeyFor(episode.type === 'video' ? 'video-episode' : 'episode', story.id, episode.number) : undefined
      if (!canAccessContent(episode, adsKey, story && story.id)) {
        media.pause?.()
        clearMediaLoadingNotice()
        return setIsPlaying(false)
      }
      try {
        // Reset the outgoing playhead. React has already committed currentMediaSrc
        // for this run, so this helper must not compete for src ownership.
        media.pause()
        try { media.currentTime = 0 } catch {}
        // React owns the src attribute through currentMediaSrc; never reassign it imperatively.

        const isVideo = episode.type === 'video'
        const configuredVolume = Number(isVideo ? accountSettings.videoVolume : accountSettings.audioVolume)
        const configuredSpeed = Number(isVideo ? accountSettings.videoSpeed : accountSettings.audioSpeed)
        const nextVolume = Number.isFinite(configuredVolume) ? clamp(configuredVolume, 0, 1) : volume
        const nextSpeed = Number.isFinite(configuredSpeed) ? clamp(configuredSpeed, 0.5, 2) : speed

        media.volume = nextVolume
        media.playbackRate = nextSpeed
        setVolume(nextVolume)
        setSpeed(nextSpeed)

        const positionKey = getMediaPositionKey({
          ...episode,
          storyId: story && story.id,
        })
        const rememberPosition = isVideo
          ? accountSettings.videoRememberPosition
          : accountSettings.audioRememberPosition
        let savedPosition = 0
        if (rememberPosition && positionKey) {
          try {
            const saved = Number(localStorage.getItem(positionKey))
            if (Number.isFinite(saved) && saved > 0) savedPosition = saved
          } catch {}
        }
        const sessionPosition = Number(restorePosition)
        if (Number.isFinite(sessionPosition) && sessionPosition > savedPosition) {
          savedPosition = sessionPosition
        }

        // Apply only this episode's own saved position, after its metadata is
        // available. Never reuse the outgoing episode's currentTime.
        const applySavedPosition = () => {
          const activeElement = episode.type === 'video' ? videoRef.current : audioRef.current
          if (runId !== mediaResolveRunRef.current || media !== activeElement) return
          const target = savedPosition > 0 && (!Number.isFinite(media.duration) || savedPosition < media.duration)
            ? savedPosition
            : 0
          try { media.currentTime = target } catch {}
          setCurrentTime(target)
        }
        if (media.readyState >= HTMLMediaElement.HAVE_METADATA) {
          applySavedPosition()
        } else {
          media.addEventListener('loadedmetadata', applySavedPosition, { once: true })
        }
        if (!shouldStartMediaAutoplay({ autoplay, userPaused: mediaUserPausedRef.current })) {
          setIsPlaying(false)
          return
        }
        // The src prop has already been committed by React. play() starts that
        // source; calling load() here would restart an in-flight mobile request.
        const startPromise = media.play()
        startPromise?.then(() => {
          if (runId === mediaResolveRunRef.current) {
            if (pendingMediaStartRef.current?.runId === runId) pendingMediaStartRef.current = null
            setIsPlaying(true)
          }
        }).catch((error) => {
          if (runId !== mediaResolveRunRef.current) return
          if (isFrozenPagePlayInterruption(error) && episode.type === 'audio') {
            pendingMediaStartRef.current = { runId, media }
            retryPendingMediaStart()
            return
          }
          mediaSessionTransitionRef.current = false
          console.error('Media play failed:', error)
          emitPlaybackDiagnostic('play_rejected', media, {
            errorName: String(error?.name || 'Error').slice(0, 80),
            errorMessage: String(error?.message || error || 'Media play was rejected').slice(0, 240),
          })
          clearMediaLoadingNotice()
          setIsPlaying(false)
        })
      } catch (error) {
        if (runId !== mediaResolveRunRef.current) return
        mediaSessionTransitionRef.current = false
        console.error('Media load failed:', error)
        emitPlaybackDiagnostic('media_load_failed', media, {
          errorName: String(error?.name || 'Error').slice(0, 80),
          errorMessage: String(error?.message || error || 'Media load failed').slice(0, 240),
        })
        clearMediaLoadingNotice()
        setIsPlaying(false)
      }
    }, 80)

    mediaLoadTimerRef.current = timerId
  }

  useEffect(() => {
    const resumePending = () => retryPendingMediaStart()
    document.addEventListener('visibilitychange', resumePending)
    window.addEventListener('pageshow', resumePending)
    window.addEventListener('focus', resumePending)
    return () => {
      document.removeEventListener('visibilitychange', resumePending)
      window.removeEventListener('pageshow', resumePending)
      window.removeEventListener('focus', resumePending)
    }
  }, [retryPendingMediaStart])

  const prepareEpisodePlayback = async (episode, story, { autoplay = true, restorePosition = 0, recoveryAttempt = false, resolvedMediaSrc = null, resolvedMediaDiagnostic = null, preserveUserPause = false } = {}) => {
    pendingMediaStartRef.current = null
    // Clear the previous episode's Pause intent only for a new user selection.
    if (!recoveryAttempt && !preserveUserPause) mediaUserPausedRef.current = false
    const runId = ++mediaResolveRunRef.current
    if (mediaLoadTimerRef.current) {
      window.clearTimeout(mediaLoadTimerRef.current)
      mediaLoadTimerRef.current = null
    }
    setIsPlaying(false)
    // During an accessible audio next-track transition, retain the outgoing
    // source until the replacement URL is ready. This keeps Android's media
    // notification alive instead of unloading the only active media element.
    if (!mediaSessionTransitionRef.current) setCurrentMediaSrc('')
    mediaTicketDiagnosticRef.current = resolvedMediaDiagnostic || null
    emitPlaybackDiagnostic('source_resolve_started', getMediaElement(), {
      stage: 'resolve_media_source',
      resolveRunId: runId,
      transition: mediaSessionTransitionRef.current ? 'next_audio' : 'standard',
    })
    showMediaLoadingNotice(
      episode.type === 'video'
        ? 'This video will load in a few seconds depending on your network.'
        : 'This episode will load in a few seconds depending on your network.',
      {
        afterMs: 20000,
        message: 'Still loading… This episode is taking longer than usual. Please wait; it may take around 30 seconds in total.',
        waitMs: 10000,
        timeoutMessage: 'Still taking longer than expected. Please keep waiting or check your network connection. A playback report will be requested only if a real media error occurs.',
      }
    )
    try {
      const mediaSrc = resolvedMediaSrc || await resolveMediaSource(episode, {
        onDiagnostic: (diagnostic) => {
          if (runId === mediaResolveRunRef.current) {
            mediaTicketDiagnosticRef.current = diagnostic
          }
        },
      })
      if (runId !== mediaResolveRunRef.current) return
      if (!mediaSrc) throw new Error('No playable media source was returned.')
      emitPlaybackDiagnostic('source_resolved', getMediaElement(), {
        stage: 'resolve_media_source',
        resolveRunId: runId,
        sourceReturned: true,
        transition: mediaSessionTransitionRef.current ? 'next_audio' : 'standard',
      })
      const guardedMediaSrc = withPlaybackTraceIdentity(withMediaListenerIdentity(mediaSrc))
      const episodeKey = `${story?.id ?? ''}:${episode?.id ?? episode?.number ?? ''}`
      mediaRecoveryRef.current = { source: guardedMediaSrc, attempts: recoveryAttempt ? 1 : 0, episodeKey, previouslyPlayable: recoveryAttempt }
      mediaPauseStartedAtRef.current = 0
      setCurrentMediaSrc(guardedMediaSrc)
      if (autoplay && !restorePosition) {
        loadAndPlay(episode, story, runId)
      } else {
        loadAndPlay(episode, story, runId, { autoplay, restorePosition })
      }
    } catch (error) {
      if (runId !== mediaResolveRunRef.current) return
      mediaSessionTransitionRef.current = false
      console.error('Media access failed:', error)
      emitPlaybackDiagnostic('source_resolve_failed', getMediaElement(), {
        mediaTicket: mediaTicketDiagnosticRef.current,
        errorName: String(error?.name || 'Error').slice(0, 80),
        errorMessage: String(error?.message || error || 'Media source could not be resolved').slice(0, 240),
      })
      // If a next-track transition kept the outgoing src attached, discard it
      // after a confirmed replacement-source failure. Never leave EP N loaded
      // underneath EP N+1's failed UI state.
      setCurrentMediaSrc('')
      const failedMedia = getMediaElement()
      if (failedMedia) {
        try {
          failedMedia.removeAttribute('src')
          failedMedia.load()
        } catch {}
      }
      mediaTicketDiagnosticRef.current = null
      clearMediaLoadingNotice()
      setIsPlaying(false)
      alert(error?.message || 'Unable to start this content. Please sign in or unlock it first.')
    }
  }

  const openPlayer = (story, episode) => {
    nextTrackResolveRunRef.current += 1
    mediaSessionTransitionRef.current = false
    if (!episode) return
    const mediaKey = `${episode.type === 'video' ? 'video' : 'audio'}:${String(story?.id ?? '')}:${String(episode?.id ?? episode?.number ?? '')}`
    if (playerOpen && analyticsActiveMediaKeyRef.current === mediaKey) {
      getMediaElement()?.play?.().catch?.(() => {})
      return
    }
    if (readerBook) {
      // Existing reader lifecycle is intentionally ordered below the player helpers.
      // eslint-disable-next-line react-hooks/immutability
      teardownReader()
    }
    const adsKey = adsKeyFor(episode.type === 'video' ? 'video-episode' : 'episode', story.id, episode.number)
    requestAccess(episode, adsKey, () => {
      if (analyticsActiveMediaKeyRef.current !== mediaKey) {
        analyticsPlaybackSessionCounterRef.current += 1
        analyticsPlaybackSessionRef.current = String(analyticsPlaybackSessionCounterRef.current)
        analyticsActiveMediaKeyRef.current = mediaKey
      }
      analyticsCurrentMediaRef.current = { story, episode }
      detachOutgoingMediaForEpisodeSwitch()
      if (isReading) stopReadAloud()
      const playerScreen = episode.type === 'video' ? 'video-player' : 'audio-player'
      pushAppHistory(playerScreen, { hjGroupsStoryId: story ? story.id : null, hjGroupsEpisodeId: episode?.id ?? null })
      setActivePlayerKind('episode')
      setCurrentStory(story)
      setCurrentEpisode(episode)
      setPlayerOpen(true)
      setFullPlayer(true)
      setCurrentTime(0)
      savePlayerSessionSnapshot({ story, episode, position: 0 })
      setDuration(0)
      void prepareEpisodePlayback(episode, story)
    }, story.id, episode.type === 'video' ? 'video' : 'audio')
  }

  const selectEpisode = (episode) => {
    nextTrackResolveRunRef.current += 1
    mediaSessionTransitionRef.current = false
    if (!currentStory) return
    const mediaKey = `${episode.type === 'video' ? 'video' : 'audio'}:${String(currentStory?.id ?? '')}:${String(episode?.id ?? episode?.number ?? '')}`
    if (playerOpen && analyticsActiveMediaKeyRef.current === mediaKey) {
      getMediaElement()?.play?.().catch?.(() => {})
      return
    }
    const adsKey = adsKeyFor(episode.type === 'video' ? 'video-episode' : 'episode', currentStory.id, episode.number)
    requestAccess(episode, adsKey, () => {
      if (analyticsActiveMediaKeyRef.current !== mediaKey) {
        analyticsPlaybackSessionCounterRef.current += 1
        analyticsPlaybackSessionRef.current = String(analyticsPlaybackSessionCounterRef.current)
        analyticsActiveMediaKeyRef.current = mediaKey
      }
      analyticsCurrentMediaRef.current = { story: currentStory, episode }
      // Stop/reset the old element before React points timeupdate handlers at the new episode.
      detachOutgoingMediaForEpisodeSwitch({ preserveSource: mediaSessionTransitionRef.current })
      setCurrentEpisode(episode)
      setCurrentTime(0)
      setDuration(0)
      savePlayerSessionSnapshot({ story: currentStory, episode, position: 0 })
      void prepareEpisodePlayback(episode, currentStory)
    }, currentStory.id, episode.type === 'video' ? 'video' : 'audio')
  }
  useEffect(() => {
    // Wait for the first catalog request to settle before deciding that a
    // cached story/episode is missing; cached admin stories may load first.
    if (playerSessionRestoreAttemptedRef.current || !catalogLoaded || !stories.length) return
    const snapshot = readPlayerSessionSnapshot()
    if (!snapshot) {
      playerSessionRestoreAttemptedRef.current = true
      return
    }

    const story = stories.find((item) => String(item?.id) === String(snapshot.storyId))
    if (!story) return
    const episode = (story.episodes || []).find((item) => (
      item?.type === snapshot.type &&
      (
        (snapshot.episodeId != null && String(item?.id) === String(snapshot.episodeId)) ||
        Number(item?.number) === Number(snapshot.episodeNumber)
      )
    ))
    if (!episode || episode.available === false) {
      clearPlayerSessionSnapshot()
      playerSessionRestoreAttemptedRef.current = true
      return
    }

    const adsKey = adsKeyFor(snapshot.type === 'video' ? 'video-episode' : 'episode', story.id, episode.number)
    if (!canAccessContent(episode, adsKey, story.id)) {
      clearPlayerSessionSnapshot()
      playerSessionRestoreAttemptedRef.current = true
      return
    }

    playerSessionRestoreAttemptedRef.current = true
    setActivePlayerKind('episode')
    setCurrentStory(story)
    setCurrentEpisode(episode)
    setPlayerOpen(true)
    setFullPlayer(false)
    setCurrentTime(Math.max(0, Number(snapshot.position) || 0))
    void prepareEpisodePlayback(episode, story, {
      autoplay: false,
      restorePosition: snapshot.position,
    })
    // Restore once after the matching catalog story becomes available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogLoaded, adminStories, telegramStories])

  // Resolve an accessible next audio source before touching the active media element.
  // Android's notification stays backed by a genuinely playing element during resolution.
  const selectNextAudioEpisode = (episode, story) => {
    const transitionRunId = ++nextTrackResolveRunRef.current
    const outgoingEpisodeKey = String(currentEpisode?.id ?? currentEpisode?.number ?? '')
    const adsKey = adsKeyFor('episode', story.id, episode.number)
    requestAccess(episode, adsKey, () => {
      if (transitionRunId !== nextTrackResolveRunRef.current) return
      void (async () => {
        let nextMediaTicketDiagnostic = null
        mediaSessionTransitionRef.current = true
        emitPlaybackDiagnostic('source_resolve_started', getMediaElement(), {
          stage: 'resolve_next_audio_before_handoff',
          targetEpisodeNumber: Number(episode?.number) || null,
        })
        try {
          const mediaSrc = await resolveMediaSource(episode, {
            onDiagnostic: (diagnostic) => { nextMediaTicketDiagnostic = diagnostic },
          })
          if (transitionRunId !== nextTrackResolveRunRef.current) return
          if (!mediaSrc) throw new Error('No playable media source was returned.')
          if (!playerOpen || String(currentStory?.id ?? '') !== String(story?.id ?? '') || String(currentEpisode?.id ?? currentEpisode?.number ?? '') !== outgoingEpisodeKey) {
            mediaSessionTransitionRef.current = false
            return
          }
          const shouldAutoplayIncoming = !mediaUserPausedRef.current
          // Keep the existing media element/source attached through the handoff.
          // Clearing src + load() here dismisses Android's notification even though
          // the incoming source is already resolved; React will replace src below.
          detachOutgoingMediaForEpisodeSwitch({ preserveSource: true })
          const nextMediaKey = 'audio:' + String(story?.id ?? '') + ':' + String(episode?.id ?? episode?.number ?? '')
          if (analyticsActiveMediaKeyRef.current !== nextMediaKey) {
            analyticsPlaybackSessionCounterRef.current += 1
            analyticsPlaybackSessionRef.current = String(analyticsPlaybackSessionCounterRef.current)
            analyticsActiveMediaKeyRef.current = nextMediaKey
          }
          analyticsCurrentMediaRef.current = { story, episode }
          mediaTicketDiagnosticRef.current = nextMediaTicketDiagnostic
          setCurrentEpisode(episode)
          setCurrentTime(0)
          setDuration(0)
          savePlayerSessionSnapshot({ story, episode, position: 0 })
          void prepareEpisodePlayback(episode, story, {
            autoplay: shouldAutoplayIncoming,
            resolvedMediaSrc: mediaSrc,
            resolvedMediaDiagnostic: nextMediaTicketDiagnostic,
            preserveUserPause: true,
          })
          if (!shouldAutoplayIncoming) mediaSessionTransitionRef.current = false
        } catch (error) {
          if (transitionRunId !== nextTrackResolveRunRef.current) return
          // A failed next-source lookup must not interrupt the currently playing episode.
          mediaSessionTransitionRef.current = false
          emitPlaybackDiagnostic('source_resolve_failed', getMediaElement(), {
            stage: 'resolve_next_audio_before_handoff',
            targetEpisodeNumber: Number(episode?.number) || null,
            mediaTicket: nextMediaTicketDiagnostic,
            errorName: String(error?.name || 'Error').slice(0, 80),
            errorMessage: String(error?.message || error || 'Next episode source could not be resolved').slice(0, 240),
          })
          alert(error?.message || 'Unable to load the next episode. The current episode is still playing.')
        }
      })()
    }, story.id, 'audio')
  }
  const nextEpisode =
    () => {
      if (
        !currentStory ||
        !currentEpisode
      ) {
        return
      }

      const episodes =
        currentStory.episodes ||
        []

      const currentIndex =
        episodes.findIndex(
          (episode) =>
            episode.number ===
            currentEpisode.number
        )

      const next =
        currentIndex >= 0
          ? episodes[
          currentIndex +
          1
          ]
          : null

      if (next) {
        const nextIsAccessibleAudio = next.type === 'audio' && canAccessContent(
          next,
          adsKeyFor('episode', currentStory.id, next.number),
          currentStory.id,
        )
        mediaSessionTransitionRef.current = currentEpisode.type === 'audio' && nextIsAccessibleAudio
        if (mediaSessionTransitionRef.current) {
          selectNextAudioEpisode(next, currentStory)
        } else {
          selectEpisode(next)
        }
      } else {
        mediaSessionTransitionRef.current = false
      }
    }

  const previousEpisode =
    () => {
      if (
        !currentStory ||
        !currentEpisode
      ) {
        return
      }

      const episodes =
        currentStory.episodes ||
        []

      const currentIndex =
        episodes.findIndex(
          (episode) =>
            episode.number ===
            currentEpisode.number
        )

      const previous =
        currentIndex > 0
          ? episodes[
          currentIndex -
          1
          ]
          : null

      if (previous) {
        selectEpisode(
          previous
        )
      }
    }

  const mediaSessionActionsRef = useRef({ nextEpisode: null, previousEpisode: null })
  useEffect(() => {
    mediaSessionActionsRef.current = { nextEpisode, previousEpisode }
  })

  const seek = (
    seconds
  ) => {
    const media =
      getMediaElement()

    if (!media) return

    const max =
      Number.isFinite(
        media.duration
      )
        ? media.duration
        : 0

    media.currentTime =
      clamp(
        media.currentTime +
        seconds,
        0,
        max
      )

    setCurrentTime(
      media.currentTime
    )
  }

  const handleTimeUpdate =
    (event) => {
      const media = event?.currentTarget || getMediaElement()

      if (!media || media !== getMediaElement() || !isCurrentMediaSource(media, currentMediaSrc, window.location.href)) return

      const nextTime = media.currentTime || 0
      if (currentEpisode?.type === 'audio' && typeof navigator !== 'undefined') {
        syncMediaSessionPositionState(navigator.mediaSession, media)
      }
      setCurrentTime(nextTime)
      if (currentStory && currentEpisode && Math.floor(nextTime) !== lastPlayerSessionPersistSecondRef.current) {
        lastPlayerSessionPersistSecondRef.current = Math.floor(nextTime)
        savePlayerSessionSnapshot({ story: currentStory, episode: currentEpisode, position: nextTime })
      }

      if (currentEpisode && nextTime > 0) {
        const rememberPosition = currentEpisode.type === 'video'
          ? accountSettings.videoRememberPosition
          : accountSettings.audioRememberPosition
        if (rememberPosition) {
          try {
            localStorage.setItem(
              getMediaPositionKey({
                ...currentEpisode,
                storyId: currentStory?.id,
              }),
              String(nextTime)
            )
          } catch {}
        }
      }
    }

  const handleMediaPlay = (event) => {
    const media = event?.currentTarget || getMediaElement()
    if (!media || media !== getMediaElement() || !isCurrentMediaSource(media, currentMediaSrc, window.location.href)) return
    emitPlaybackDiagnostic('play', media)
    const analyticsMedia = analyticsCurrentMediaRef.current
    const episode = analyticsMedia?.episode || currentEpisode
    const story = analyticsMedia?.story || currentStory
    if (!episode) return
    if (!analyticsPlaybackSessionRef.current) {
      analyticsPlaybackSessionCounterRef.current += 1
      analyticsPlaybackSessionRef.current = String(analyticsPlaybackSessionCounterRef.current)
    }
    const playbackSession = analyticsPlaybackSessionRef.current
    const isVideo = episode.type === 'video'
    void trackUserActivity(isVideo ? 'video_play' : 'episode_play', {
      story_id: normalizeStoryAnalyticsId(story && story.id),
      episode_id: isVideo ? null : (Number.isFinite(Number(episode.id)) ? Number(episode.id) : null),
      video_story_id: isVideo ? normalizeStoryAnalyticsId(story && story.id) : null,
      video_episode_id: isVideo ? (Number.isFinite(Number(episode.id)) ? Number(episode.id) : null) : null,
      access_type: episode.accessType ?? episode.access_type ?? null,
      metadata: { episode_number: episode.number ?? episode.episode_number ?? null },
    }, `play:${playbackSession}`)
    const mediaDuration = Number(media?.duration)
    void startMediaListener(Number.isFinite(mediaDuration) && mediaDuration > 0 ? mediaDuration : 0)
  }

  const handleMediaError = (event) => {
    const media = event?.currentTarget || getMediaElement()
    if (!media || media !== getMediaElement() || !isCurrentMediaSource(media, currentMediaSrc, window.location.href)) return
    const recovery = mediaRecoveryRef.current
    const episodeKey = `${currentStory?.id ?? ''}:${currentEpisode?.id ?? currentEpisode?.number ?? ''}`
    const online = typeof navigator !== 'undefined' && navigator.onLine === true
    if (shouldRefreshPreviouslyPlayableSource({
      errorCode: media.error?.code,
      online,
      previouslyPlayable: recovery.episodeKey === episodeKey && recovery.previouslyPlayable,
      attempts: recovery.episodeKey === episodeKey ? recovery.attempts : 0,
      userPaused: mediaUserPausedRef.current,
      playerOpen,
      ended: media.ended,
    })) {
      const resumeAt = Math.max(0, Number(media.currentTime) || 0)
      mediaRecoveryRef.current = { ...recovery, attempts: 1 }
      emitPlaybackDiagnostic('media_recovery_started', media, {
        recovery: 'fresh_ticket_after_prior_play',
        resumeAt: Number(resumeAt.toFixed(2)),
        attempt: 1,
      })
      showMediaLoadingNotice('Refreshing the audio connection…', { persistent: true })
      void prepareEpisodePlayback(currentEpisode, currentStory, { autoplay: true, restorePosition: resumeAt, recoveryAttempt: true })
      return
    }
    handleMediaDiagnostic(event)
    console.error('Media playback failed:', currentEpisode?.src)
    clearMediaLoadingNotice()
    const mediaResourceTiming = getMediaResourceDiagnostics(
      typeof performance !== 'undefined' && media.currentSrc
        ? performance.getEntriesByName(media.currentSrc)
        : []
    )
    const failure = classifyPlaybackFailure({
      online: typeof navigator !== 'undefined' ? navigator.onLine : null,
      mediaErrorCode: media.error?.code,
      mediaResponseStatus: mediaResourceTiming?.responseStatus,
    })
    showMediaLoadingNotice(failure.message, { persistent: true })
    setIsPlaying(false)
  }

  const handleMediaPause = (event) => {
    // Ignore a delayed pause from a previous element or source.
    const media = event?.currentTarget || getMediaElement()
    if (!media || media !== getMediaElement() || !media.paused || !isCurrentMediaSource(media, currentMediaSrc, window.location.href)) return
    mediaPauseStartedAtRef.current = getPlaybackClockNow()
    if (currentStory && currentEpisode) {
      savePlayerSessionSnapshot({ story: currentStory, episode: currentEpisode, position: media.currentTime || 0 })
    }
    // The outgoing element must pause briefly while the next source is attached.
    // During this guarded handoff, keep the Android Media Session alive and retain
    // the outgoing listener until the incoming episode starts its own listener.
    // Otherwise Chrome may dismiss the notification before the next track can play.
    if (mediaSessionTransitionRef.current && currentEpisode?.type === 'audio') {
      // Chrome may temporarily infer that the page is not playing while the
      // media element is paused/loading during a track handoff. Reassert the
      // declared Media Session state so Android keeps the notification alive.
      try {
        if (typeof navigator !== 'undefined' && navigator.mediaSession) {
          navigator.mediaSession.playbackState = 'playing'
        }
      } catch {}
      emitPlaybackDiagnostic('transition_pause_preserved', media, {
        stage: 'next_audio_handoff',
        mediaSessionPlaybackState: typeof navigator !== 'undefined' ? navigator.mediaSession?.playbackState || null : null,
      })
      return
    }
    emitPlaybackDiagnostic('pause', media)
    if (currentEpisode?.type === 'audio' && typeof navigator !== 'undefined') {
      syncMediaSessionPositionState(navigator.mediaSession, media)
    }
    // The shared element can dispatch a late pause for its previous source
    // after a newly selected episode has already resumed playback.
    void stopMediaListener()
  }

  const handleLoadedMetadata =
    (event) => {
      const media = event?.currentTarget || getMediaElement()

      if (!media || media !== getMediaElement() || !isCurrentMediaSource(media, currentMediaSrc, window.location.href)) return
      clearMediaLoadingNotice()
      emitPlaybackDiagnostic('loadedmetadata', media)

      const mediaDuration = Number.isFinite(media.duration) ? media.duration : 0
      setDuration(mediaDuration)
      if (currentEpisode?.type === 'audio' && typeof navigator !== 'undefined') {
        syncMediaSessionPositionState(navigator.mediaSession, media)
      }
    }

  const handleEnded =
    (event) => {
      const media = event?.currentTarget || getMediaElement()
      if (!media || media !== getMediaElement() || !isCurrentMediaSource(media, currentMediaSrc, window.location.href)) return
      emitPlaybackDiagnostic('ended', media)
      void stopMediaListener()
      const analyticsMedia = analyticsCurrentMediaRef.current
      const episode = analyticsMedia?.episode || currentEpisode
      const story = analyticsMedia?.story || currentStory
      if (episode) {
        const playbackSession = analyticsPlaybackSessionRef.current
        const isVideo = episode.type === 'video'
        if (playbackSession) {
          void trackUserActivity(isVideo ? 'video_complete' : 'episode_complete', {
            story_id: normalizeStoryAnalyticsId(story && story.id),
            episode_id: isVideo ? null : (Number.isFinite(Number(episode.id)) ? Number(episode.id) : null),
            video_story_id: isVideo ? normalizeStoryAnalyticsId(story && story.id) : null,
            video_episode_id: isVideo ? (Number.isFinite(Number(episode.id)) ? Number(episode.id) : null) : null,
            metadata: { episode_number: episode.number ?? episode.episode_number ?? null },
          }, `complete:${playbackSession}`)
        }
      }

      analyticsPlaybackSessionRef.current = null
      analyticsCurrentMediaRef.current = null
      analyticsActiveMediaKeyRef.current = null
      setIsPlaying(false)

      try {
        if (currentEpisode) {
          localStorage.removeItem(
            getMediaPositionKey({
              ...currentEpisode,
              storyId: currentStory?.id,
            })
          )
        }
      } catch {}

      const shouldAutoplayNext = shouldAutoPlayNext({
        mediaType: currentEpisode?.type,
        audioAutoplay: accountSettings.audioAutoplay,
        videoAutoplay: accountSettings.videoAutoplay,
      })

      if (shouldAutoplayNext) {
        nextEpisode()
      } else {
        mediaSessionTransitionRef.current = false
      }
    }

  useEffect(() => {
    if (typeof navigator === 'undefined' || currentEpisode?.type !== 'audio') return
    const mediaSession = navigator.mediaSession
    if (!mediaSession) return
    const metadata = createMediaSessionMetadata(
      typeof window !== 'undefined' ? window.MediaMetadata : null,
      currentEpisode,
      currentStory,
    )
    if (metadata) {
      try { mediaSession.metadata = metadata } catch {}
    }
  }, [
    currentEpisode?.id,
    currentEpisode?.number,
    currentEpisode?.title,
    currentEpisode?.type,
    currentStory?.id,
    currentStory?.title,
  ])

  useEffect(() => {
    if (typeof navigator === 'undefined') return undefined
    const mediaSession = navigator.mediaSession
    const media = audioRef.current
    if (!mediaSession || currentEpisode?.type !== 'audio' || !media) return undefined

    const registeredActions = []
    const registerAction = (action, handler) => {
      try {
        mediaSession.setActionHandler(action, handler)
        registeredActions.push(action)
      } catch {}
    }
    const seekTo = (requestedTime) => {
      const activeAudio = audioRef.current
      const target = getMediaSessionSeekTarget(requestedTime, activeAudio?.duration)
      if (!activeAudio || target === null) return
      try {
        activeAudio.currentTime = target
        syncMediaSessionPositionState(mediaSession, activeAudio)
        setCurrentTime(target)
      } catch {}
    }

    registerAction('play', () => {
      mediaUserPausedRef.current = false
      pendingMediaStartRef.current = null
      const activeAudio = audioRef.current
      if (!activeAudio) return
      try {
        Promise.resolve(activeAudio.play()).catch(() => setIsPlaying(false))
      } catch {
        setIsPlaying(false)
      }
    })
    registerAction('pause', () => {
      mediaSessionTransitionRef.current = false
      mediaUserPausedRef.current = true
      pendingMediaStartRef.current = null
      const activeAudio = audioRef.current
      if (!activeAudio) return
      try { activeAudio.pause() } catch {}
    })
    registerAction('seekbackward', (details = {}) => {
      const activeAudio = audioRef.current
      if (!activeAudio) return
      const offset = Number.isFinite(Number(details.seekOffset)) ? Number(details.seekOffset) : 10
      seekTo((Number(activeAudio.currentTime) || 0) - Math.max(0, offset))
    })
    registerAction('seekforward', (details = {}) => {
      const activeAudio = audioRef.current
      if (!activeAudio) return
      const offset = Number.isFinite(Number(details.seekOffset)) ? Number(details.seekOffset) : 10
      seekTo((Number(activeAudio.currentTime) || 0) + Math.max(0, offset))
    })
    registerAction('seekto', (details = {}) => {
      if (Number.isFinite(Number(details.seekTime))) seekTo(Number(details.seekTime))
    })
    registerAction('previoustrack', () => mediaSessionActionsRef.current.previousEpisode?.())
    registerAction('nexttrack', () => mediaSessionActionsRef.current.nextEpisode?.())

    return () => {
      for (const action of registeredActions) {
        try { mediaSession.setActionHandler(action, null) } catch {}
      }
    }
  }, [currentEpisode?.type])



  useEffect(() => {
    if (typeof navigator === 'undefined' || currentEpisode?.type !== 'audio') return
    const mediaSession = navigator.mediaSession
    const media = audioRef.current
    if (!mediaSession) return

    try {
      if (!mediaSessionTransitionRef.current) {
        mediaSession.playbackState = currentMediaSrc
          ? (isPlaying ? 'playing' : 'paused')
          : 'paused'
      }
    } catch {}

    if (media) {
      syncMediaSessionPositionState(mediaSession, media)
    }
  }, [currentEpisode?.type, currentMediaSrc, isPlaying, currentTime, duration])

  useEffect(() => {
    if (currentEpisode?.type === 'audio' || typeof navigator === 'undefined') return
    const mediaSession = navigator.mediaSession
    if (!mediaSession) return
    try { mediaSession.metadata = null } catch {}
    try { mediaSession.playbackState = 'none' } catch {}
  }, [currentEpisode?.type])

  const changeProgress =
    (event) => {
      const value =
        Number(
          event.target.value
        )

      const media =
        getMediaElement()

      if (!media) return

      media.currentTime =
        value

      setCurrentTime(
        value
      )
    }

  const changeVolume =
    (event) => {
      const value =
        Number(
          event.target.value
        )

      setVolume(value)

      if (audioRef.current) {
        audioRef.current.volume =
          value
      }

      if (videoRef.current) {
        videoRef.current.volume =
          value
      }

      if (
        speechUtteranceRef.current
      ) {
        speechUtteranceRef.current.volume =
          value
      }

      window.dispatchEvent?.(new CustomEvent('hj-tts-volume', { detail: value }))

      if (activePlayerKind === 'readaloud') {
        handleAccountSettingsChange({ ...accountSettings, ttsVolume: value })
      } else if (currentEpisode?.type === 'video') {
        handleAccountSettingsChange({ ...accountSettings, videoVolume: value })
      } else if (currentEpisode?.type === 'audio') {
        handleAccountSettingsChange({ ...accountSettings, audioVolume: value })
      }
    }

  const updateTtsSetting =
    (key, value) => {
      const current = readTtsSettings()
      const next = {
        ...current,
        [key]: value,
      }

      try {
        localStorage.setItem(
          TTS_SETTINGS_KEY,
          JSON.stringify(next)
        )
      } catch { }

      setTtsSettings(next)
      if (key === 'tamilVoice' || key === 'englishVoice') {
        setAccountSettings((current) => ({
          ...current,
          [key]: value,
        }))
      }
    }

  const changeSpeed =
    (value) => {
      const nextSpeed = clamp(Number(value), 0.5, 2)
      if (!Number.isFinite(nextSpeed)) return
      setSpeed(nextSpeed)

      const media = getMediaElement()
      if (media) {
        try { media.playbackRate = nextSpeed } catch {}
      }

      // TTS has a separate control in the Read Aloud player. Never broadcast
      // a media-player speed change to the TTS speech bridge.
      if (currentEpisode?.type === 'video') {
        handleAccountSettingsChange({ ...accountSettings, videoSpeed: nextSpeed })
      } else if (currentEpisode?.type === 'audio') {
        handleAccountSettingsChange({ ...accountSettings, audioSpeed: nextSpeed })
      }
    }

  const startSleepTimer =
    (minutes) => {
      if (
        sleepTimerRef.current
      ) {
        clearTimeout(
          sleepTimerRef.current
        )
      }

      if (
        minutes === 0
      ) {
        setSleepMinutes(0)
        setAccountSettings((current) => ({
          ...current,
          sleepTimer: 0,
        }))
        return
      }

      sleepTimerRef.current =
        setTimeout(() => {
          const media =
            getMediaElement()

          if (media) {
            media.pause()
          }

          stopReadAloud()

          setIsPlaying(
            false
          )

          setSleepMinutes(
            0
          )
        }, minutes * 60 * 1000)

      setSleepMinutes(minutes)
      setAccountSettings((current) => ({
        ...current,
        sleepTimer: minutes,
      }))
    }

  const closePlayer =
    () => {
      const currentScreen = typeof window !== 'undefined'
        ? window.history.state?.hjGroupsScreen
        : null
      if (currentScreen === 'audio-player' || currentScreen === 'video-player') {
        replaceAppHistory(screenForPage(page))
      }

      const media =
        getMediaElement()

      if (media) {
        media.pause()
      }

      clearPlayerSessionSnapshot()
      playerSessionRestoreAttemptedRef.current = true
      setPlayerOpen(false)
      setFullPlayer(false)
      setPlayerLocked(false)
      setIsPlaying(false)
      analyticsPlaybackSessionRef.current = null
      analyticsCurrentMediaRef.current = null
      analyticsActiveMediaKeyRef.current = null
      mediaResolveRunRef.current += 1
      nextTrackResolveRunRef.current += 1
      mediaSessionTransitionRef.current = false
      if (mediaLoadTimerRef.current) {
        window.clearTimeout(mediaLoadTimerRef.current)
        mediaLoadTimerRef.current = null
      }
      setCurrentMediaSrc('')
      clearMediaLoadingNotice()

      setActivePlayerKind(
        (kind) =>
          kind ===
            'episode'
            ? null
            : kind
      )
    }

  /* =======================================================
     STORY / LIBRARY
  ======================================================= */

  const openStoryDetails =
    (story) => {
      const storyAnalyticsId = normalizeStoryAnalyticsId(story && (story.id ?? story.story_id))
      void trackUserActivity('story_view', {
        story_id: storyAnalyticsId,
        metadata: { source: 'story_details' },
      }, storyAnalyticsId ? `story-view:${storyAnalyticsId}` : null)

      setSelectedStory(
        story
      )
      setPreDetailsPage(screenForPage(page))
      pushAppHistory('story-details', { hjGroupsStoryId: story ? story.id : null })
      setStoryEpisodeRangeStart(0)
      setStoryEpisodeVisibleEnd(50)

      setPage('story')

      window.scrollTo({
        top: 0,
        behavior: 'smooth',
      })
    }

  useEffect(() => {
    if (webPushRouteHandledRef.current || typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const storyId = params.get('hj_story')
    if (!storyId) return
    const episodeNumber = params.get('hj_episode')
    const story = stories.find((item) => String(item?.id) === String(storyId))
    if (!story) return
    webPushRouteHandledRef.current = storyId + ':' + (episodeNumber || '')
    const cleanUrl = new URL(window.location.href)
    cleanUrl.searchParams.delete('hj_story')
    cleanUrl.searchParams.delete('hj_episode')
    cleanUrl.searchParams.delete('hj_open')
    window.history.replaceState(window.history.state || {}, document.title, cleanUrl.pathname + cleanUrl.search + cleanUrl.hash)
    if (episodeNumber) {
      const episode = (story.episodes || []).find((item) => String(item?.number) === String(episodeNumber))
      if (episode) {
        openPlayer(story, episode)
        return
      }
    }
    openStoryDetails(story)
  }, [stories, openPlayer, openStoryDetails])

  const closeStoryDetails =
    () => {
      // Do not rely on a possibly stale history entry for the stories return.
      // Clear the detail selection and explicitly restore the originating catalogue.
      const targetPage = preDetailsPage === 'library' ? 'library' : 'home'
      setSelectedStory(null)
      setStoryEpisodeRangeStart(0)
      setStoryEpisodeVisibleEnd(50)
      setPage(targetPage)
      replaceAppHistory(targetPage === 'library' ? 'library' : 'home')
      requestAnimationFrame(() => {
        if (targetPage === 'home') {
          document.getElementById('stories')?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          })
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' })
        }
      })
    }

  const addToLibrary =
    (story) => {
      setLibrary(
        (previous) => {
          if (
            previous.some(
              (item) =>
                item.id ===
                story.id
            )
          ) {
            return previous
          }

          const next = [
            ...previous,
            story,
          ]

          saveList(
            'hj_user_library',
            next
          )

          if (user?.id) void syncStoryLibrary(story.id, true)
          return next
        }
      )

      setLibraryMessage(
        '✓ Added to My Library'
      )

      setTimeout(
        () =>
          setLibraryMessage(
            ''
          ),
        2200
      )
    }

  const removeFromLibrary =
    (storyId) => {
      setLibrary(
        (previous) => {
          const next =
            previous.filter(
              (item) =>
                item.id !==
                storyId
            )

          saveList(
            'hj_user_library',
            next
          )

          if (user?.id) void syncStoryLibrary(storyId, false)
          return next
        }
      )

      setLibraryMessage(
        '✓ Removed from My Library'
      )

      setTimeout(
        () =>
          setLibraryMessage(
            ''
          ),
        2200
      )
    }

  const toggleBookLibrary =
    (book) => {
      setBookLibrary(
        (previous) => {
          const exists =
            previous.some(
              (item) =>
                item.id ===
                book.id
            )

          const next =
            exists
              ? previous.filter(
                (item) =>
                  item.id !==
                  book.id
              )
              : [
                ...previous,
                book,
              ]

          saveList(
            'hj_user_book_library',
            next
          )

          return next
        }
      )

      const exists =
        bookLibrary.some(
          (item) =>
            item.id ===
            book.id
        )

      setLibraryMessage(
        exists
          ? '✓ Removed from My Library'
          : '✓ Added to My Library'
      )

      setTimeout(
        () =>
          setLibraryMessage(
            ''
          ),
        2200
      )
    }

  /* =======================================================
     LOGOUT
  ======================================================= */

  const openAccountSettings = () => {
    pushAppHistory('account-settings')
    setPage('account-settings')
  }

  const handleLogout =
    async () => {
      await supabase.auth.signOut()

      setPage('home')

      setSelectedBook(null)
      setSelectedVideo(null)
      setSelectedStory(null)
    }

  /* =======================================================
     READER FILE CLEANUP
  ======================================================= */

  const cleanupReaderObjectUrl =
    () => {
      if (
        readerObjectUrlRef.current
      ) {
        try {
          URL.revokeObjectURL(
            readerObjectUrlRef.current
          )
        } catch { }

        readerObjectUrlRef.current =
          null
      }
    }

  /* =======================================================
     READ ALOUD WORD HIGHLIGHT
  ======================================================= */

  const clearReadAloudHighlight = () => {
    const clearDocument = (doc) => {
      if (!doc?.querySelectorAll) return
      doc.querySelectorAll('mark.reader-speech-word').forEach((mark) => {
        const parent = mark.parentNode
        if (!parent) return
        parent.replaceChild(doc.createTextNode(mark.textContent || ''), mark)
        parent.normalize()
      })
    }

    clearDocument(readerBodyRef.current)

    const iframe = epubContainerRef.current?.querySelector('iframe')
    try {
      clearDocument(iframe?.contentDocument)
    } catch { }
  }

  const highlightReadAloudWord = (chunk, charIndex) => {
    // Never mutate the live PDF canvas/text layer or the EPUB iframe DOM.
    // Doing so can trigger a compositor repaint/black flash on mobile.
    const text = String(chunk || '')
    const index = Math.max(0, Number(charIndex) || 0)
    const wordMatch = text.slice(index).match(/[^\s.,!?;:()[\]{}"“”‘’]+/u)
    setReadAloudWord(wordMatch?.[0] || '')
  }

  const animateReaderTurn = (direction, callback) => {
    setReaderPageTurn(direction)
    window.setTimeout(() => {
      callback?.()
      window.setTimeout(() => setReaderPageTurn(''), 380)
    }, 30)
  }



  const requestBookPageAccess = (pageNumber, onGranted) => {
    if (canReadBookPage(pageNumber)) {
      onGranted?.()
      return true
    }

    if (!readerBook) return false

    const targetPage = Math.max(1, Number(pageNumber) || 1)
    const completeAccess = () => {
      if (!readerPreviewOnly || targetPage <= BOOK_FREE_PAGES) {
        onGranted?.()
        return
      }

      pendingFullBookTargetRef.current = targetPage
      pendingFullBookActionRef.current = onGranted
      const readerSessionRunId = readerMediaSessionRunRef.current

      void resolveBookSource(readerBook, { previewOnly: false })
        .then((source) => {
          if (readerSessionRunId !== readerMediaSessionRunRef.current) return
          const guardedSource = withMediaListenerIdentity(source)
          setReaderPreviewOnly(false)
          setReaderLoading(true)
          setReaderResolvedFile(null)
          setReaderFile(guardedSource)
          void startMediaListener(0, { item: readerBook, sourceUrl: guardedSource, kind: 'document' })
        })
        .catch((error) => {
          if (readerSessionRunId !== readerMediaSessionRunRef.current) return
          pendingFullBookTargetRef.current = null
          pendingFullBookActionRef.current = null
          setReaderError(error?.message || 'Unable to load the unlocked book.')
          setReaderLoading(false)
        })
    }

    requestAccess(
      readerBook,
      getBookAccessKey(readerBook),
      completeAccess,
      readerBook.id,
      'book'
    )
    return false
  }

  /* =======================================================
     STOP READ ALOUD
  ======================================================= */

  const stopReadAloud =
    () => {
      speechRunRef.current +=
        1

      pendingAutoReadRef.current =
        false

      speechChunksRef.current =
        []

      speechChunkIndexRef.current =
        0

      speechChunkRetryRef.current = 0

      if (
        'speechSynthesis' in
        window
      ) {
        window.speechSynthesis.cancel()
      }

      speechUtteranceRef.current =
        null

      setIsReading(false)
      setReadAloudProgress(0)
      setReadAloudLabel('')
      setReadAloudWord('')
      clearReadAloudHighlight()
    }

  /* =======================================================
     READER TEXT
  ======================================================= */

  const getPdfPageText =
    async () => {
      const pdf = pdfDocumentRef.current
      if (!pdf) return ''

      try {
        const page = await pdf.getPage(pdfPage)
        const content = await page.getTextContent()
        const items = (content?.items || []).filter((item) => String(item?.str || '').trim())
        let output = ''
        let previous = null

        for (const item of items) {
          const value = String(item?.str || '').replace(/\s+/g, ' ').trim()
          if (!value) continue
          const x = Number(item?.transform?.[4])
          const y = Number(item?.transform?.[5])
          const previousX = Number(previous?.transform?.[4])
          const previousY = Number(previous?.transform?.[5])
          const previousWidth = Number(previous?.width) || 0
          const sameLine = Number.isFinite(y) && Number.isFinite(previousY) && Math.abs(y - previousY) < 3
          const gap = Number.isFinite(x) && Number.isFinite(previousX) ? x - (previousX + previousWidth) : 0
          const punctuation = /^[.,!?;:、。！？；：)\]}%…]/u.test(value)
          if (previous?.hasEOL || (!sameLine && output)) output += '\n'
          else if (output && sameLine && gap > 1.5 && !punctuation && !/\s$/u.test(output)) output += ' '
          output += value
          previous = item
        }

        return output.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      } catch (error) {
        console.warn('PDF text extraction failed:', error)
        return ''
      }
    }

  const getEpubText =
    () => {
      const container =
        epubContainerRef.current

      if (!container)
        return ''

      const iframe =
        container.querySelector(
          'iframe'
        )

      if (!iframe)
        return ''

      try {
        const doc =
          iframe.contentDocument

        if (!doc)
          return ''

        return cleanSpeechText(
          doc.body?.innerText ||
          doc.documentElement
            ?.innerText ||
          ''
        )
      } catch (error) {
        console.warn(
          'EPUB text extraction failed:',
          error
        )

        return ''
      }
    }

  const getCurrentReaderText =
    async () => {
      if (
        readerType ===
        'pdf'
      ) {
        return getPdfPageText()
      }

      if (
        readerType ===
        'epub'
      ) {
        /*
          EPUB iframe can need a small
          amount of time after rendering.
        */
        let text =
          getEpubText()

        if (!text) {
          await sleep(120)
          text =
            getEpubText()
        }

        if (!text) {
          await sleep(300)
          text =
            getEpubText()
        }

        return text
      }

      return ''
    }

  /* =======================================================
     READ ALOUD ENGINE
  ======================================================= */

  const speakNextChunk =
    (runId) => {
      if (
        speechRunRef.current !==
        runId
      ) {
        return
      }

      const chunks =
        speechChunksRef.current

      const index =
        speechChunkIndexRef.current

      if (
        index >=
        chunks.length
      ) {
        setIsReading(false)
        setReadAloudProgress(100)

        const continueReading =
          () => {
            if (
              speechRunRef.current !==
              runId
            ) {
              return
            }

            /*
              PDF:
              Page 1 → Page 2 → ...
            */
            if (
              readerType ===
              'pdf'
            ) {
              if (
                pdfPages > 0 &&
                pdfPage <
                pdfPages
              ) {
                requestBookPageAccess(
                  pdfPage + 1,
                  () => {
                    pendingAutoReadRef.current = true
                    animateReaderTurn('next', () => {
                      setPdfPage((current) => Math.min(current + 1, pdfPages))
                    })
                  }
                )

                return
              }
            }

            /*
              EPUB:
              next EPUB location.
            */
            if (
              readerType ===
              'epub' &&
              epubReady
            ) {
              requestBookPageAccess(
                epubPage + 1,
                () => {
                  pendingAutoReadRef.current = true
                  animateReaderTurn('next', () => epubNext())
                }
              )
            }
          }

        setReadAloudLabel(
          'Finished'
        )

        continueReading()

        return
      }

      const chunk =
        chunks[index]

      const total =
        chunks.length

      setReadAloudLabel(
        `Reading ${index + 1
        } / ${total}`
      )

      const utterance =
        new SpeechSynthesisUtterance(
          chunk
        )

      const hasTamil = /[\u0B80-\u0BFF]/u.test(chunk)
      const voices = window.speechSynthesis.getVoices?.() || []

      const preferredTamil = String(ttsSettings.tamilVoice || accountSettings.tamilVoice || '')
        .replace(/Neural$/i, '')
        .split('-')
        .filter(Boolean)
        .pop() || 'Pallavi'
      const preferredEnglish = String(ttsSettings.englishVoice || accountSettings.englishVoice || '')
        .replace(/Neural$/i, '')
        .split('-')
        .filter(Boolean)
        .pop() || 'Neerja'

      const tamilVoice =
        voices.find((item) =>
          /^(ta)(?:[-_]|$)/i.test(String(item.lang || '')) &&
          String(item.name || '').toLowerCase().includes(preferredTamil.toLowerCase())
        ) ||
        voices.find((item) => /^(ta)(?:[-_]|$)/i.test(String(item.lang || '')))

      const indianEnglish =
        voices.find((item) =>
          /^en[-_]IN(?:[-_]|$)/i.test(String(item.lang || '')) &&
          String(item.name || '').toLowerCase().includes(preferredEnglish.toLowerCase())
        ) ||
        voices.find((item) => /^en[-_]IN(?:[-_]|$)/i.test(String(item.lang || '')))

      utterance.lang = hasTamil ? 'ta-IN' : 'en-IN'
      utterance.voice = hasTamil ? (tamilVoice || speechVoiceRef.current || null) : (indianEnglish || speechVoiceRef.current || null)
      const configuredTtsSpeed = Number(accountSettings.ttsSpeed)
      const configuredTtsVolume = Number(accountSettings.ttsVolume)
      const ttsRate = Number.isFinite(configuredTtsSpeed) ? Math.max(0.5, Math.min(2, configuredTtsSpeed)) : speed
      const ttsVolume = Number.isFinite(configuredTtsVolume) ? Math.max(0, Math.min(1, configuredTtsVolume)) : volume
      utterance.rate = hasTamil ? Math.min(Math.max(ttsRate, 0.75), 0.98) : Math.min(Math.max(ttsRate, 0.8), 1.1)
      utterance.pitch = 1
      utterance.volume = ttsVolume

      speechUtteranceRef.current =
        utterance

      utterance.onstart =
        () => {
          if (
            speechRunRef.current !==
            runId
          ) {
            return
          }

          setIsReading(
            true
          )

          setReadAloudProgress(
            Math.round(
              (index /
                total) *
              100
            )
          )
        }

      utterance.onboundary =
        (event) => {
          if (
            speechRunRef.current !==
            runId
          ) {
            return
          }

          if (
            typeof event.charIndex ===
            'number'
          ) {
            highlightReadAloudWord(
              chunk,
              event.charIndex
            )

            const withinChunk =
              chunk.length
                ? event.charIndex /
                chunk.length
                : 0

            const overall =
              ((index +
                withinChunk) /
                total) *
              100

            setReadAloudProgress(
              clamp(
                overall,
                0,
                100
              )
            )
          }
        }

      utterance.onend =
        () => {
          if (
            speechRunRef.current !==
            runId
          ) {
            return
          }

          speechChunkIndexRef.current +=
            1

          speechChunkRetryRef.current = 0

          speakNextChunk(
            runId
          )
        }

      utterance.onerror =
        (event) => {
          if (
            speechRunRef.current !==
            runId
          ) {
            return
          }

          /*
            `canceled` happens when we
            intentionally stop speech.
          */
          if (
            event?.error ===
            'canceled' ||
            event?.error ===
            'interrupted'
          ) {
            return
          }

          if (event?.error !== 'audio-failed' && event?.error !== 'tts-failed') {
            console.warn(
              'Speech synthesis error:',
              event
            )
          }

          // Keep Read Aloud alive when the speech engine itself reports a
          // transient failure. Online provider failures use the bridge's
          // native-browser fallback above.
          const retryCount = speechChunkRetryRef.current
          if (retryCount < 2) {
            speechChunkRetryRef.current = retryCount + 1
            setReadAloudLabel(
              `TTS retry ${retryCount + 1} / 2…`
            )
            setTimeout(() => {
              if (speechRunRef.current !== runId) return
              speakNextChunk(runId)
            }, 900)
            return
          }

          // Do not trap the reader forever on one bad network/TTS chunk.
          // Move to the next chunk/page while keeping Read Aloud active.
          console.warn('Skipping failed TTS chunk after retries.')
          speechChunkRetryRef.current = 0
          speechChunkIndexRef.current += 1
          speakNextChunk(runId)
        }

      /*
        IMPORTANT: do NOT call cancel() here.
        This function is invoked either (a) once,
        from readAloud(), right after we already
        cancelled any prior speech, or (b) from a
        previous utterance's onend handler, at
        which point nothing is speaking. Calling
        cancel() immediately before speak() in
        either case is a well-known trigger for
        Chrome silently dropping the utterance
        (no onstart, no onend, no onerror) or
        firing a spurious onerror — which is what
        produced the "Speech stopped" state.
      */
      try {
        window.speechSynthesis.resume()
      } catch { }

      window.speechSynthesis.speak(
        utterance
      )

      /*
        Watchdog: Chrome occasionally drops a
        speak() call silently (no events fire at
        all). If onstart hasn't fired shortly
        after, retry once before giving up.
      */
      setTimeout(() => {
        if (
          speechRunRef.current !== runId
        ) {
          return
        }

        if (
          speechUtteranceRef.current !==
          utterance
        ) {
          return
        }

        if (
          window.__hjEdgeTtsPending ||
          window.__hjEdgeTtsActiveAudio ||
          window.speechSynthesis.speaking ||
          window.speechSynthesis.pending
        ) {
          return
        }

        try {
          window.speechSynthesis.resume()
          window.speechSynthesis.speak(
            utterance
          )
        } catch { }
      }, 900)
    }

  // This function intentionally captures the current reader state;
  // the ref-sync effect below keeps the latest implementation available.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const readAloud =
    async () => {
      if (
        !('speechSynthesis' in
          window)
      ) {
        alert(
          'Read Aloud is not supported in this browser.'
        )

        return
      }

      if (isReading) {
        stopReadAloud()
        return
      }

      if (
        !readerBook ||
        !readerType
      ) {
        return
      }

      if (
        activePlayerKind ===
        'episode'
      ) {
        const media =
          getMediaElement()

        if (media) {
          media.pause()
        }

        setIsPlaying(false)
      }

      setActivePlayerKind(
        'readaloud'
      )

      /*
        Cancel anything previously speaking.
      */
      speechRunRef.current +=
        1

      const runId =
        speechRunRef.current

      window.speechSynthesis.cancel()

      setReadAloudLabel(
        'Preparing…'
      )

      const text =
        await getCurrentReaderText()

      if (
        speechRunRef.current !==
        runId
      ) {
        return
      }

      if (!text.trim()) {
        setReadAloudLabel(
          ''
        )

        alert(
          readerType === 'pdf'
            ? 'This PDF page has no readable text. If the PDF is scanned/image-only, OCR or a text layer is required for Read Aloud.'
            : 'No readable text was found in this EPUB chapter.'
        )

        return
      }

      const chunks =
        chunkTextForSpeech(
          text,
          /[\u0B80-\u0BFF]/u.test(text) ? 180 : 240
        )

      if (!chunks.length) {
        alert(
          'No readable text was found.'
        )

        return
      }

      speechChunksRef.current =
        chunks

      speechChunkIndexRef.current =
        0

      speechChunkRetryRef.current = 0

      setReadAloudProgress(
        0
      )

      setReadAloudLabel(
        `Reading 1 / ${chunks.length}`
      )

      speakNextChunk(
        runId
      )
    }

  useEffect(() => {
    readAloudRef.current = readAloud
  }, [readAloud])

  /* =======================================================
     READER CLEANUP
  ======================================================= */

  const teardownReader =
    () => {
      readerMediaSessionRunRef.current += 1
      void stopMediaListener()
      stopReadAloud()

      const epubRendition = epubRenditionRef.current
      const epubBook = epubBookRef.current
      const locationPromise = epubLocationsPromiseRef.current

      const destroyEpub = () => {
        try {
          epubRendition?.destroy()
        } catch { }
        try {
          epubBook?.destroy()
        } catch { }
      }

      // epub.js Locations.destroy() clears its internal _locations array.
      // Never destroy a book while locations.generate() is still running.
      if (locationPromise && epubBook) {
        locationPromise.catch(() => {}).finally(destroyEpub)
      } else {
        destroyEpub()
      }

      epubLocationsPromiseRef.current = null
      epubRenditionRef.current = null
      epubBookRef.current = null

      pdfDocumentRef.current =
        null

      cleanupReaderObjectUrl()

      readerPositionRestoredRef.current = false
      setReaderOpen(false)

      setReaderFile(null)
      setReaderFilePath('')
      setReaderResolvedFile(
        null
      )

      setReaderType(null)
      setReaderBook(null)
      setReaderPreviewOnly(false)
      pendingFullBookTargetRef.current = null
      pendingFullBookActionRef.current = null

      setReaderError('')
      setReaderLoading(false)
      clearMediaLoadingNotice()

      setPdfPages(0)
      setPdfPage(1)
      setPdfScale(1)
      setPdfOutline([])

      setEpubPage(1)
      setEpubPages(0)
      setEpubFontScale(100)
      setEpubReady(false)
      setEpubLocationsReady(false)
      setEpubToc([])
      setEpubCurrentHref('')

      setChapterPanelOpen(
        false
      )

      setReaderFullscreen(
        false
      )

      setActivePlayerKind(
        (kind) =>
          kind ===
            'readaloud'
            ? null
            : kind
      )
    }

  useEffect(() => {
    teardownReaderRef.current = teardownReader
  }, [teardownReader])

  const minimizeTtsPlayer =
    () => {
      setTtsSettingsOpen(false)
      setChapterPanelOpen(false)
      setTtsPlayerMinimized(true)
    }

  const restoreTtsPlayer =
    () => {
      if (readerLocked) return
      setTtsPlayerMinimized(false)
    }

  const toggleReaderLock =
    () => {
      if (readerLocked) {
        setReaderLocked(false)
        setTtsPlayerMinimized(false)
        return
      }

      setTtsSettingsOpen(false)
      setChapterPanelOpen(false)
      setReaderLocked(true)
      setTtsPlayerMinimized(true)
    }

  const closeReaderView =
    () => {
      if (readerLocked) return
      goBackApp('book-reader', () => {
        teardownReader()
        if (selectedBook) setPage('book-details')
      })
    }

  const navigateTopLevel = (nextPage) => {
    const currentScreen = typeof window !== 'undefined'
      ? window.history.state?.hjGroupsScreen
      : null

    if (currentScreen === 'book-reader') teardownReader()
    if (currentScreen === 'audio-player' || currentScreen === 'video-player') setFullPlayer(false)

    setSelectedStory(null)
    setSelectedBook(null)
    setSelectedVideo(null)
    setBooksModalOpen(false)
    setVideoModalOpen(false)
    replaceAppHistory(nextPage === 'home' ? 'home' : nextPage)
    setPage(nextPage)

    requestAnimationFrame(() => {
      if (nextPage === 'home') {
        document.getElementById('stories')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    })
  }

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    if (!window.history.state?.hjGroupsNav) {
      replaceAppHistory('home', { hjGroupsPage: 'home' })
    }

    const handleAppHistoryBack = (event) => {
      const target = event.state?.hjGroupsNav ? String(event.state.hjGroupsScreen || 'home') : ''
      if (!target) {
        setFullPlayer(false)
        return
      }

      if (target === 'story-details') {
        setFullPlayer(false)
        setPage('story')
        setSelectedBook(null)
        setSelectedVideo(null)
      } else if (target === 'book-details') {
        setFullPlayer(false)
        teardownReader()
        setPage('book-details')
        setSelectedStory(null)
        setSelectedVideo(null)
      } else if (target === 'video-details') {
        setFullPlayer(false)
        setPage('video-details')
        setSelectedStory(null)
        setSelectedBook(null)
      } else if (target === 'account-settings') {
        setFullPlayer(false)
        setPage('account-settings')
      } else {
        const targetPage = target === 'audio-list' ? 'home' : target
        setFullPlayer(false)
        setPage(targetPage)
        setSelectedStory(null)
        setSelectedBook(null)
        setSelectedVideo(null)
        setBooksModalOpen(false)
        setVideoModalOpen(false)
        requestAnimationFrame(() => {
          if (target === 'audio-list') {
            document.getElementById('stories')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          } else {
            window.scrollTo({ top: 0, behavior: 'smooth' })
          }
        })
      }
    }

    window.addEventListener('popstate', handleAppHistoryBack)
    return () => window.removeEventListener('popstate', handleAppHistoryBack)
    // This listener intentionally mounts once; navigation helpers are stable for the SPA lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const closeReadAloud =
    () => {
      teardownReader()
    }

  /* =======================================================
     OPEN BOOK
  ======================================================= */

  useEffect(() => {
    if (!readerOpen || !readerBook?.id) return undefined
    const page = readerType === 'epub' ? epubPage : pdfPage
    if (!Number.isInteger(Number(page)) || Number(page) < 1) return undefined
    const pageKey = `${analyticsReaderSessionRef.current || readerBook.id}:${readerType}:${page}`
    if (analyticsReaderPageRef.current === pageKey) return undefined
    analyticsReaderPageRef.current = pageKey
    void trackUserActivity('book_page', {
      book_id: Number.isFinite(Number(readerBook.id)) ? Number(readerBook.id) : null,
      metadata: { page: Number(page), reader_type: readerType },
    }, `book-page:${pageKey}`)
    return undefined
  }, [readerOpen, readerBook?.id, readerType, pdfPage, epubPage])

  const openReaderForBook =
    (
      book,
      {
        autoRead = false,
      } = {}
    ) => {
      if (!book) return

      if (
        readerBook &&
        readerBook.id !==
        book.id
      ) {
        teardownReader()
      }

      if (playerOpen) {
        setFullPlayer(false)
      }

      const bookAccessKey = adsKeyFor('book', book.id)
      const hasFullAccess = canAccessContent(book, bookAccessKey, book.id, 'book')
      const previewOnly = !hasFullAccess &&
        isBookPreviewPageFree(1, book, contentAccessSettings)

      if (!hasFullAccess && !previewOnly) {
        requestAccess(book, bookAccessKey, () => openReaderForBook(book, { autoRead }), book.id, 'book')
        return
      }

      showMediaLoadingNotice('This book will load in a few seconds depending on your network.')

      analyticsReaderSessionCounterRef.current += 1
      analyticsReaderSessionRef.current = String(analyticsReaderSessionCounterRef.current)
      analyticsReaderPageRef.current = null
      void trackUserActivity('book_open', {
        book_id: Number.isFinite(Number(book?.id)) ? Number(book.id) : null,
        access_type: book?.accessType ?? book?.access_type ?? null,
        metadata: { type: book?.type || null },
      })

      setReaderBook(book)
      setReaderPreviewOnly(previewOnly)

      setReaderType(
        book.type === 'epub'
          ? 'epub'
          : 'pdf'
      )

      setReaderFile('')
      const readerSessionRunId = ++readerMediaSessionRunRef.current
      void resolveBookSource(book, { previewOnly }).then((source) => {
        if (readerSessionRunId !== readerMediaSessionRunRef.current) return
        if (source) {
          const guardedSource = withMediaListenerIdentity(source)
          setReaderFile(guardedSource)
          void startMediaListener(0, { item: book, sourceUrl: guardedSource, kind: 'document' })
        }
      }).catch((error) => {
        if (readerSessionRunId !== readerMediaSessionRunRef.current) return
        console.error('Book media access failed:', error)
        clearMediaLoadingNotice()
        setReaderError(error?.message || 'Unable to open this book.')
        setReaderLoading(false)
      })

      setReaderFilePath(
        book.filePath ||
        ''
      )

      setReaderResolvedFile(
        null
      )

      setReaderError('')
      setReaderLoading(
        true
      )

      readerPositionRestoredRef.current = false
      pushAppHistory('book-reader', { hjGroupsBookId: book ? book.id : null })
      setReaderOpen(true)
      setTtsPlayerMinimized(false)
      setReaderLocked(false)
      setTtsSettingsOpen(false)

      const configuredReaderSize = clamp(Number(accountSettings.readerFontSize) || 100, 75, 180)
      const configuredReaderTheme = String(accountSettings.readerTheme || 'dark')
      setReaderTheme(configuredReaderTheme)
      setEpubFontScale(configuredReaderSize)

      setPdfPage(1)
      setPdfPages(0)
      setPdfScale(clamp(Number(accountSettings.readerPdfScale) || 1, 0.5, 2.5))
      setPdfOutline([])

      setEpubPage(1)
      setEpubPages(0)
      setEpubFontScale(100)
      setEpubReady(false)
      setEpubLocationsReady(false)
      setEpubToc([])
      setEpubCurrentHref('')

      setChapterPanelOpen(
        false
      )

      pendingAutoReadRef.current =
        autoRead

      if (autoRead) {
        setActivePlayerKind(
          'readaloud'
        )
      }
    }

  const startReadingBook =
    (book) => {
      if (!book) return
      openReaderForBook(book)
    }

  const startReadAloudForBook =
    (book) => {
      if (!book) return
      openReaderForBook(book, { autoRead: true })
    }

  const openBook =
    (book) => {
      // Remember whether the detail view came from the full Books page or
      // the legacy Books modal. Never reopen a modal over the full catalogue.
      setPreDetailsPage(
        booksModalOpen ? 'books-modal' : (page === 'books' ? 'books' : page)
      )

      pushAppHistory('book-details', { hjGroupsBookId: book ? book.id : null })
      setBooksModalOpen(false)

      setSelectedBook(
        book
      )

      setPage(
        'book-details'
      )

      window.scrollTo({
        top: 0,
        behavior: 'smooth',
      })
    }

  /* =======================================================
     READER FILE LOADING
  ======================================================= */

  useEffect(() => {
    if (!readerOpen || !readerType) return undefined

    let timer = window.setTimeout(() => {
      const hasVisibleContent =
        readerType === 'pdf'
          ? !!document.querySelector('.reader-body-full .react-pdf__Page canvas')
          : !!document.querySelector('.reader-body-full .epub-reader iframe')

      if (!hasVisibleContent && readerLoading && !readerError) {
        setReaderLoading(false)
        setReaderError(
          readerType === 'pdf'
            ? 'PDF renderer did not become visible. Please try opening the book again.'
            : 'EPUB renderer did not become visible. Please try opening the book again.'
        )
      }
    }, 15000)

    return () => window.clearTimeout(timer)
  }, [readerOpen, readerType, readerLoading, readerError])

  useEffect(() => {
    if (
      !readerType ||
      !readerFile
    ) {
      return undefined
    }

    let cancelled = false

    const loadFile =
      async () => {
        setReaderLoading(
          true
        )

        setReaderError('')
        setReaderResolvedFile(
          null
        )

        try {
          const storagePath =
            readerFilePath ||
            getStoragePathFromPublicUrl(
              readerFile,
              'books'
            )

          let blob

          if (
            storagePath ||
            readerFile.includes(
              '/storage/v1/object/'
            )
          ) {
            blob =
              await downloadStorageFile(
                {
                  bucket: 'books',
                  path:
                    storagePath,
                  url: readerFile,
                }
              )
          } else if (
            readerFile.startsWith(
              '/'
            ) ||
            readerFile.startsWith(
              './'
            )
          ) {
            const response =
              await fetch(
                readerFile
              )

            if (!response.ok) {
              throw new Error(
                `Could not fetch book file (${response.status})`
              )
            }

            blob =
              await response.blob()
          } else {
            blob =
              await downloadStorageFile(
                {
                  bucket: 'books',
                  path:
                    readerFilePath,
                  url: readerFile,
                }
              )
          }

          if (cancelled)
            return

          if (
            !blob ||
            blob.size === 0
          ) {
            throw new Error(
              'The book file is empty.'
            )
          }

          if (readerType === 'pdf') {
            const header = new TextDecoder().decode(await blob.slice(0, 5).arrayBuffer())
            if (header !== '%PDF-') {
              throw new Error('The selected file is not a valid PDF.')
            }
          }

          if (readerType === 'epub') {
            const headerBytes = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
            if (headerBytes[0] !== 0x50 || headerBytes[1] !== 0x4b) {
              throw new Error('The selected file is not a valid EPUB archive.')
            }
          }

          const objectUrl =
            URL.createObjectURL(
              blob
            )

          readerObjectUrlRef.current =
            objectUrl

          setReaderResolvedFile(
            objectUrl
          )

          setReaderLoading(
            false
          )
        } catch (error) {
          if (cancelled)
            return

          console.error(
            'Book file loading failed:',
            error
          )

          clearMediaLoadingNotice()
          setReaderResolvedFile(
            null
          )

          setReaderLoading(
            false
          )

          setReaderError(
            error?.message ||
            'Failed to load this book file.'
          )
        }
      }

    loadFile()

    return () => {
      cancelled = true
    }
  }, [
    readerType,
    readerFile,
    readerFilePath,
  ])

  /* =======================================================
     PDF
  ======================================================= */

  const extractPdfOutline =
    async (
      pdf
    ) => {
      try {
        const outline =
          await pdf.getOutline()

        if (!outline) {
          setPdfOutline([])
          return
        }

        const resolveItems =
          async (
            items,
            level = 0
          ) => {
            const output = []

            for (
              const item of items
            ) {
              if (!item) continue

              let pageNumber =
                null

              try {
                let destination =
                  item.dest

                if (
                  typeof destination ===
                  'string'
                ) {
                  destination =
                    await pdf.getDestination(
                      destination
                    )
                }

                if (
                  Array.isArray(
                    destination
                  ) &&
                  destination[0]
                ) {
                  const index =
                    await pdf.getPageIndex(
                      destination[0]
                    )

                  pageNumber =
                    index + 1
                }
              } catch { }

              output.push({
                id:
                  `${level}-${item.title}-${pageNumber}-${Math.random()}`,
                title:
                  item.title ||
                  'Untitled Chapter',
                page:
                  pageNumber,
                level,
                items:
                  item.items
                    ? await resolveItems(
                      item.items,
                      level + 1
                    )
                    : [],
              })
            }

            return output
          }

        const resolved =
          await resolveItems(
            outline
          )

        setPdfOutline(
          resolved
        )
      } catch (error) {
        console.warn(
          'PDF outline unavailable:',
          error
        )

        setPdfOutline([])
      }
    }

  const handlePdfLoadSuccess =
    async (pdf) => {
      clearMediaLoadingNotice()
      pdfDocumentRef.current =
        pdf

      setPdfPages(
        pdf.numPages
      )

      const pendingTarget = pendingFullBookTargetRef.current
      const pendingAction = pendingFullBookActionRef.current

      if (Number.isInteger(Number(pendingTarget)) && Number(pendingTarget) > 0) {
        setPdfPage(clamp(Number(pendingTarget), 1, pdf.numPages))
      } else {
        setPdfPage(
          (current) =>
            clamp(
              current,
              1,
              pdf.numPages
            )
        )
      }

      setReaderLoading(
        false
      )

      await extractPdfOutline(
        pdf
      )

      if (pendingTarget !== null && pendingTarget !== undefined) {
        pendingFullBookTargetRef.current = null
        pendingFullBookActionRef.current = null
        if (pendingAction) window.setTimeout(() => pendingAction(), 0)
      }

      if (
        pendingAutoReadRef.current
      ) {
        pendingAutoReadRef.current =
          false

        setTimeout(
          () =>
            readAloudRef.current(),
          500
        )
      }
    }

  /* =======================================================
     EPUB
  ======================================================= */

  const flattenToc =
    (
      items,
      level = 0
    ) => {
      const result = []

      for (
        const item of items ||
        []
      ) {
        if (!item)
          continue

        result.push({
          label:
            item.label ||
            'Chapter',
          href:
            item.href ||
            '',
          level,
        })

        if (
          item.subitems?.length
        ) {
          result.push(
            ...flattenToc(
              item.subitems,
              level + 1
            )
          )
        }
      }

      return result
    }

  /* =======================================================
     ZOOM
  ======================================================= */

  function applyEpubReaderAppearance() {
    const rendition = epubRenditionRef.current
    if (!rendition) return

    try {
      rendition.themes.fontSize(String(Math.round(epubFontScale)) + '%')
    } catch {}

    try {
      const iframe = epubContainerRef.current?.querySelector('iframe')
      const doc = iframe?.contentDocument
      if (!doc) return

      let style = doc.getElementById('hj-epub-reader-appearance')
      if (!style) {
        style = doc.createElement('style')
        style.id = 'hj-epub-reader-appearance'
        doc.head?.appendChild(style)
      }

      const palettes = {
        dark: { background: '#111522', color: '#f4f5fb' },
        paper: { background: '#fbf7ef', color: '#26231e' },
        sepia: { background: '#f1e3c7', color: '#3d2d1f' },
        night: { background: '#0a1730', color: '#dcecff' },
      }
      const palette = palettes[readerTheme] || palettes.dark
      style.textContent =
        'html,body{background:' + palette.background + ' !important;color:' + palette.color + ' !important;}' +
        'body,body *{color:' + palette.color + ' !important;}' +
        'img{max-width:100% !important;height:auto !important;}' +
        '::selection{background:rgba(124,131,255,.35) !important;}'
    } catch {}
  }


  useEffect(() => {
    if (
      readerType !== 'epub' ||
      !readerResolvedFile ||
      !epubContainerRef.current
    ) {
      return undefined
    }

    let cancelled =
      false

    let book = null
    let rendition = null

    const setupEpub =
      async () => {
        setEpubReady(false)
        setReaderError('')
        setReaderLoading(
          true
        )

        try {
          const response =
            await fetch(
              readerResolvedFile
            )

          if (!response.ok) {
            throw new Error(
              `EPUB request failed (${response.status})`
            )
          }

          const arrayBuffer =
            await response.arrayBuffer()

          if (
            !arrayBuffer ||
            arrayBuffer.byteLength ===
            0
          ) {
            throw new Error(
              'EPUB file is empty.'
            )
          }

          if (cancelled)
            return

          const container =
            epubContainerRef.current

          if (!container) {
            throw new Error(
              'EPUB reader container is unavailable.'
            )
          }

          container.innerHTML =
            ''

          book =
            ePub(
              arrayBuffer
            )

          epubBookRef.current =
            book

          // Sanitize chapter markup before epub.js builds its sandboxed
          // iframe. This keeps the reader script-free and prevents harmless
          // about:srcdoc blocked-script console noise without enabling
          // allowScriptedContent (which would weaken EPUB isolation).
          try {
            book.spine?.hooks?.serialize?.register(function (output) {
              const backslash = String.fromCharCode(92)
              const scriptPattern =
                '<script' +
                backslash +
                'b[^>]*>[' +
                backslash +
                's' +
                backslash +
                'S]*?' +
                backslash +
                '/script>'

              this.output = String(output || '')
                .replace(new RegExp(scriptPattern, 'gi'), '')
            })
          } catch (error) {
            console.warn('EPUB safety hook unavailable:', error)
          }

          /*
            Read EPUB's navigation
            table of contents.
          */
          try {
            const navigation =
              await book.loaded
                .navigation

            if (
              !cancelled &&
              navigation
            ) {
              const toc =
                flattenToc(
                  navigation.toc
                )

              setEpubToc(
                toc
              )
            }
          } catch (error) {
            console.warn(
              'EPUB TOC unavailable:',
              error
            )

            setEpubToc([])
          }

          const width =
            Math.max(
              container.clientWidth ||
              1,
              1
            )

          const height =
            Math.max(
              container.clientHeight ||
              1,
              1
            )

          rendition =
            book.renderTo(
              container,
              {
                width,
                height,
                flow:
                  'paginated',
                manager:
                  'default',
                allowScriptedContent: false,
              }
            )

          epubRenditionRef.current =
            rendition

          rendition.on(
            'relocated',
            (location) => {
              if (
                cancelled
              ) {
                return
              }

              const start =
                location?.start

              /*
                `start.displayed.page/.total` are
                the position WITHIN THE CURRENT
                CHAPTER only (epub.js pagination
                is per-section), so they undercount
                a real book. Prefer whole-book
                locations once they're generated;
                fall back to the per-chapter values
                only until then so the UI isn't
                blank while locations build.
              */
              const book = epubBookRef.current

              const locations = (() => {
                try {
                  return book?.locations || null
                } catch {
                  return null
                }
              })()

              const locationCount = (() => {
                try {
                  return Number(locations?.length) || 0
                } catch {
                  return 0
                }
              })()

              const hasLocations =
                locationCount > 0

              if (
                hasLocations &&
                start?.cfi &&
                locations
              ) {
                const index =
                  locations.locationFromCfi(
                    start.cfi
                  )

                if (
                  Number.isFinite(
                    index
                  ) &&
                  index >= 0
                ) {
                  setEpubPage(
                    index + 1
                  )
                }

                setEpubPages(locationCount)
              } else if (
                start?.displayed
              ) {
                setEpubPage(
                  start.displayed
                    .page || 1
                )

                setEpubPages(
                  start.displayed
                    .total || 0
                )
              }

              if (
                start?.href
              ) {
                setEpubCurrentHref(
                  start.href
                )
              }
            }
          )

          rendition.on(
            'rendered',
            () => {
              if (
                cancelled
              ) {
                return
              }

              setEpubReady(
                true
              )

              setReaderLoading(
                false
              )
               clearMediaLoadingNotice()

              try {
                rendition.themes.fontSize(
                  `${epubFontScale}%`
                )
              } catch { }

              window.setTimeout(() => {
                if (!cancelled) applyEpubReaderAppearance()
              }, 0)

              if (
                pendingAutoReadRef.current
              ) {
                pendingAutoReadRef.current =
                  false

                setTimeout(
                  () =>
                    readAloudRef.current(),
                  400
                )
              }
            }
          )

          await rendition.display()

          if (cancelled)
            return

          try {
            rendition.themes.fontSize(
              `${epubFontScale}%`
            )
          } catch { }

          window.setTimeout(() => {
            if (!cancelled) applyEpubReaderAppearance()
          }, 0)

          setEpubReady(
            true
          )

          setReaderLoading(
            false
          )
           clearMediaLoadingNotice()

          if (
            pendingAutoReadRef.current
          ) {
            pendingAutoReadRef.current =
              false

            setTimeout(
              () =>
                readAloudRef.current(),
              400
            )
          }

          /*
            Generate real whole-book locations in
            the background (this is what makes
            "Page N / TOTAL" reflect the actual
            book instead of the current chapter).
            Runs after first paint so it never
            blocks opening the book. 1600 chars
            per "page" matches epub.js's own
            default/typical convention.
          */
          let locations = null
          try {
            locations = book?.locations || null
          } catch {
            locations = null
          }

          if (locations?.generate) {
            const generationPromise = Promise.resolve().then(() => locations.generate(1600))
            epubLocationsPromiseRef.current = generationPromise

            generationPromise
              .then(() => {
                if (cancelled || epubBookRef.current !== book) return

                const locationCount = (() => {
                  try {
                    return Number(locations.length) || 0
                  } catch {
                    return 0
                  }
                })()

                setEpubLocationsReady(locationCount > 0)
                setEpubPages(locationCount)

                const pendingTarget = pendingFullBookTargetRef.current
                const pendingAction = pendingFullBookActionRef.current

                if (Number.isInteger(Number(pendingTarget)) && Number(pendingTarget) > 0 && locations?.cfiFromLocation) {
                  const target = Math.min(Number(pendingTarget), locationCount || Number(pendingTarget))
                  const cfi = locations.cfiFromLocation(Math.max(0, target - 1))
                  Promise.resolve(rendition.display(cfi)).then(() => {
                    if (cancelled || epubBookRef.current !== book) return
                    setEpubPage(target)
                    pendingFullBookTargetRef.current = null
                    pendingFullBookActionRef.current = null
                    if (pendingAction) window.setTimeout(() => pendingAction(), 0)
                  }).catch(() => {})
                } else {
                  try {
                    const currentCfi =
                      rendition.currentLocation()
                        ?.start?.cfi

                    if (currentCfi) {
                      const index =
                        locations.locationFromCfi(
                          currentCfi
                        )

                      if (
                        Number.isFinite(
                          index
                        ) &&
                        index >= 0
                      ) {
                        setEpubPage(
                          index + 1
                        )
                      }
                    }
                  } catch { }
                }
              })
              .catch(() => {
                // Location generation is optional; chapter-relative pagination still works.
              })
              .finally(() => {
                if (epubLocationsPromiseRef.current === generationPromise) {
                  epubLocationsPromiseRef.current = null
                }
              })
          }
        } catch (error) {
          if (cancelled)
            return

          console.error(
            'EPUB setup failed:',
            error
          )

          setEpubReady(false)

          setReaderLoading(
            false
          )

          setReaderError(
            error?.message ||
            'Could not load this EPUB file.'
          )
        }
      }

    setupEpub()

    return () => {
      cancelled = true

      const locationPromise = epubLocationsPromiseRef.current
      const destroyEpub = () => {
        try {
          rendition?.destroy()
        } catch { }

        try {
          book?.destroy()
        } catch { }

        if (epubRenditionRef.current === rendition) {
          epubRenditionRef.current = null
        }

        if (epubBookRef.current === book) {
          epubBookRef.current = null
        }
      }

      if (locationPromise && book) {
        locationPromise.catch(() => {}).finally(destroyEpub)
      } else {
        destroyEpub()
      }

      if (epubLocationsPromiseRef.current === locationPromise) {
        epubLocationsPromiseRef.current = null
      }
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    readerType,
    readerResolvedFile,
  ])

  /* =======================================================
     EPUB NEXT / PREVIOUS
  ======================================================= */

  const epubPrevious =
    async () => {
      if (
        !epubRenditionRef.current ||
        !epubReady
      ) {
        return
      }

      try {
        await epubRenditionRef.current.prev()
      } catch (error) {
        console.warn(
          'EPUB previous failed:',
          error
        )
      }
    }

  const epubNext =
    async () => {
      if (
        !epubRenditionRef.current ||
        !epubReady
      ) {
        return
      }

      try {
        await epubRenditionRef.current.next()
      } catch (error) {
        console.warn(
          'EPUB next failed:',
          error
        )
      }
    }

  /* =======================================================
     READER NAVIGATION
  ======================================================= */

  const readerPrevious =
    () => {
      const wasReading = isReading
      if (isReading) stopReadAloud()

      if (readerType === 'pdf') {
        if (pdfPage <= 1) return
        animateReaderTurn('prev', () => setPdfPage((current) => Math.max(1, current - 1)))
      } else {
        animateReaderTurn('prev', () => epubPrevious())
      }

      if (wasReading) pendingAutoReadRef.current = true
    }

  const readerNext =
    () => {
      const wasReading = isReading
      if (isReading) stopReadAloud()

      if (readerType === 'pdf') {
        const target = readerPreviewOnly && pdfPage >= BOOK_FREE_PAGES
          ? pdfPage + 1
          : Math.min(pdfPages || pdfPage + 1, pdfPage + 1)
        if (target <= pdfPage) return
        requestBookPageAccess(target, () => {
          animateReaderTurn('next', () => setPdfPage(target))
        })
      } else {
        const targetPage = epubPage + 1
        requestBookPageAccess(targetPage, () => {
          animateReaderTurn('next', () => {
            const locations = epubBookRef.current?.locations
            const cfi = locations?.cfiFromLocation?.(Math.max(0, targetPage - 1))
            if (cfi && epubRenditionRef.current) void epubRenditionRef.current.display(cfi)
            else void epubNext()
          })
        })
      }

      if (wasReading) pendingAutoReadRef.current = true
    }

  /* =======================================================
     CHAPTER JUMP
  ======================================================= */

  const jumpToPdfChapter =
    async (
      item
    ) => {
      if (
        !item?.page
      ) {
        return
      }

      if (isReading) {
        stopReadAloud()
      }

      requestBookPageAccess(item.page, () => {
        animateReaderTurn(item.page >= pdfPage ? 'next' : 'prev', () => {
          setPdfPage(item.page)
          setChapterPanelOpen(false)
        })
      })
    }

  const jumpToEpubChapter =
    async (
      item
    ) => {
      if (
        !item?.href ||
        !epubRenditionRef.current
      ) {
        return
      }

      if (isReading) {
        stopReadAloud()
      }

      try {
        await epubRenditionRef.current.display(item.href)
        const location = epubRenditionRef.current.currentLocation()
        const cfi = location?.start?.cfi
        const book = epubBookRef.current
        let locations = null
        let hasLocations = false
        try {
          locations = book?.locations || null
          hasLocations = Number(locations?.length) > 0
        } catch {
          locations = null
          hasLocations = false
        }
        const target = cfi && hasLocations && locations
          ? locations.locationFromCfi(cfi) + 1
          : epubPage

        if (!canReadBookPage(target)) {
          let locations = null
          try {
            locations = book?.locations || null
          } catch {
            locations = null
          }
          if (locations?.cfiFromLocation) {
            await epubRenditionRef.current.display(
              locations.cfiFromLocation(Math.max(0, BOOK_FREE_PAGES - 1))
            )
          }
          const freePageLimit = Math.min(
            BOOK_FREE_PAGES,
            Number(locations?.length) || BOOK_FREE_PAGES
          )
          setEpubPage(freePageLimit)
          requestBookPageAccess(target, () => {
            animateReaderTurn('next', async () => {
              await epubRenditionRef.current.display(item.href)
              setEpubPage(target)
              setChapterPanelOpen(false)
            })
          })
          return
        }

        animateReaderTurn(target >= epubPage ? 'next' : 'prev', () => {})
        setChapterPanelOpen(false)
      } catch (error) {
        console.warn(
          'EPUB chapter jump failed:',
          error
        )
      }
    }



  /* =======================================================
     EPUB PAGE / LOCATION INPUT
  ======================================================= */

  const jumpEpubByPage = async (
    pageNumber
  ) => {
    if (
      !epubBookRef.current ||
      !epubRenditionRef.current ||
      !epubReady
    ) {
      return
    }

    const book =
      epubBookRef.current

    const locations = (() => {
      try {
        return book?.locations || null
      } catch {
        return null
      }
    })()

    const total = (() => {
      try {
        return Number(locations?.length) || 0
      } catch {
        return 0
      }
    })()

    if (!locations || !total) {
      alert(
        'EPUB page locations are still being prepared. Please try again in a moment.'
      )
      return
    }

    const target = Math.max(
      1,
      Math.min(
        Number(pageNumber) || 1,
        total
      )
    )

    const locationIndex =
      target - 1

    try {
      const cfi =
        locations.cfiFromLocation(
          locationIndex
        )

      if (!cfi) return

      if (isReading) {
        stopReadAloud()
      }

      pendingAutoReadRef.current = false

      requestBookPageAccess(target, async () => {
        animateReaderTurn(target >= epubPage ? 'next' : 'prev', async () => {
          await epubRenditionRef.current.display(cfi)
          setEpubPage(target)
        })
      })
    } catch (error) {
      console.warn(
        'EPUB page jump failed:',
        error
      )
    }
  }


  useEffect(() => {
    if (readerType !== 'epub' || !epubReady) return
    applyEpubReaderAppearance()
    // applyEpubReaderAppearance intentionally tracks reader state above; it is
    // recreated with the component render and is not an external subscription.
  }, [readerType, epubReady, epubFontScale, readerTheme]) // eslint-disable-line react-hooks/exhaustive-deps

  const saveReaderSetting = (key, value) => {
    handleAccountSettingsChange({
      ...accountSettings,
      [key]: value,
    })
  }

  const zoomIn =
    () => {
      if (readerType === 'pdf') {
        const next = Number(Math.min(2.5, pdfScale + 0.25).toFixed(2))
        setPdfScale(next)
        saveReaderSetting('readerPdfScale', next)
        return
      }

      const next = Math.min(200, epubFontScale + 10)
      setEpubFontScale(next)
      saveReaderSetting('readerFontSize', next)
    }

  const zoomOut =
    () => {
      if (readerType === 'pdf') {
        const next = Number(Math.max(0.5, pdfScale - 0.25).toFixed(2))
        setPdfScale(next)
        saveReaderSetting('readerPdfScale', next)
        return
      }

      const next = Math.max(60, epubFontScale - 10)
      setEpubFontScale(next)
      saveReaderSetting('readerFontSize', next)
    }

  const zoomReset =
    () => {
      if (readerType === 'pdf') {
        setPdfScale(1)
        saveReaderSetting('readerPdfScale', 1)
        window.requestAnimationFrame?.(() => {
          readerBodyRef.current?.scrollTo?.({ left: 0, behavior: 'auto' })
        })
        return
      }

      setEpubFontScale(100)
      saveReaderSetting('readerFontSize', 100)
      window.requestAnimationFrame?.(() => {
        try {
          epubRenditionRef.current?.themes?.fontSize('100%')
          epubRenditionRef.current?.resize?.()
        } catch {}
        applyEpubReaderAppearance()
      })
    }

  /* =======================================================
     FULLSCREEN
  ======================================================= */

  const toggleReaderFullscreen =
    async () => {
      const element =
        readerContainerRef.current

      if (!element) return

      try {
        if (
          !document.fullscreenElement
        ) {
          await element.requestFullscreen?.()
        } else {
          await document.exitFullscreen?.()
        }
      } catch (error) {
        console.warn(
          'Fullscreen failed:',
          error
        )

        alert(
          'Fullscreen is not supported in this browser.'
        )
      }
    }

  useEffect(() => {
    const handleFullscreen =
      () => {
        setReaderFullscreen(
          !!document.fullscreenElement
        )

        setTimeout(() => {
          try {
            epubRenditionRef.current?.resize()
          } catch { }
        }, 100)
      }

    document.addEventListener(
      'fullscreenchange',
      handleFullscreen
    )

    return () =>
      document.removeEventListener(
        'fullscreenchange',
        handleFullscreen
      )
  }, [])

  /* =======================================================
     RESIZE
  ======================================================= */

  useEffect(() => {
    const handleResize =
      () => {
        try {
          epubRenditionRef.current?.resize()
        } catch { }
      }

    window.addEventListener(
      'resize',
      handleResize
    )

    return () =>
      window.removeEventListener(
        'resize',
        handleResize
      )
  }, [])

  /* =======================================================
     PDF RENDERED
  ======================================================= */

  const handlePageRendered =
    () => {
      clearMediaLoadingNotice()
      if (
        readerBodyRef.current
      ) {
        readerBodyRef.current.scrollTop =
          0
      }

      if (
        pendingAutoReadRef.current
      ) {
        pendingAutoReadRef.current =
          false

        setTimeout(
          () =>
            readAloudRef.current(),
          250
        )
      }
    }

  /* =======================================================
     KEYBOARD
  ======================================================= */

  useEffect(() => {
    const handleKeyDown =
      (event) => {
        if (!readerOpen)
          return

        if (
          event.key ===
          'ArrowLeft'
        ) {
          event.preventDefault()
          readerPrevious()
        }

        if (
          event.key ===
          'ArrowRight'
        ) {
          event.preventDefault()
          readerNext()
        }

        if (
          event.key ===
          'Escape'
        ) {
          closeReaderView()
        }
      }

    window.addEventListener(
      'keydown',
      handleKeyDown
    )

    return () =>
      window.removeEventListener(
        'keydown',
        handleKeyDown
      )

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    readerOpen,
    readerType,
    pdfPages,
    isReading,
    epubReady,
  ])

  /* =======================================================
     GLOBAL CLEANUP
  ======================================================= */

  useEffect(() => {
    return () => {
      stopReadAloud()

      if (
        sleepTimerRef.current
      ) {
        clearTimeout(
          sleepTimerRef.current
        )
      }

      cleanupReaderObjectUrl()
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* =======================================================
     NOW PLAYING
  ======================================================= */

  const nowPlaying =
    activePlayerKind ===
      'episode' &&
      currentStory &&
      currentEpisode
      ? {
        kind: 'episode',
        title:
          currentStory.title,
        subtitle:
          `Episode ${currentEpisode.number}`,
        cover:
          currentStory.cover,
      }
      : activePlayerKind ===
        'readaloud' &&
        readerBook
        ? {
          kind: 'readaloud',
          title:
            readerBook.title,
          subtitle:
            readerType ===
              'pdf'
              ? `Page ${pdfPage} / ${pdfPages ||
              '—'
              }`
              : `Page ${epubPage} / ${epubPages ||
              '—'
              }`,
          cover:
            readerBook.cover,
        }
        : null

  const togglePlayback =
    () => {
      if (
        nowPlaying?.kind ===
        'episode'
      ) {
        togglePlay()
      } else if (
        nowPlaying?.kind ===
        'readaloud'
      ) {
        readAloud()
      }
    }

  const closeNowPlaying =
    () => {
      if (
        nowPlaying?.kind ===
        'episode'
      ) {
        closePlayer()
      } else if (
        nowPlaying?.kind ===
        'readaloud'
      ) {
        closeReadAloud()
      }
    }

  const expandNowPlaying =
    () => {
      if (
        nowPlaying?.kind ===
        'episode'
      ) {
        const playerScreen = nowPlaying?.episode?.type === 'video' || currentEpisode?.type === 'video'
          ? 'video-player'
          : 'audio-player'
        pushAppHistory(playerScreen, { hjGroupsStoryId: currentStory?.id ?? null, hjGroupsEpisodeId: currentEpisode?.id ?? null })
        setFullPlayer(true)
        setPlayerOpen(true)
      } else if (
        nowPlaying?.kind ===
        'readaloud'
      ) {
        setReaderOpen(true)
      }
    }

  /* =======================================================
     FILTER
  ======================================================= */

  const filteredStories =
    activeCategory === 'All'
      ? stories
      : stories.filter(
        (story) =>
          hasGenre(story.genre, activeCategory)
      )

  const languageFilteredStories = filteredStories.filter(
    (story) => matchesLanguage(story, audioLanguageFilter)
  )

  const searchedStories =
    searchText.trim()
      ? languageFilteredStories.filter(
        (story) =>
          story.title
            .toLowerCase()
            .includes(
              searchText
                .toLowerCase()
            )
      )
      : languageFilteredStories

  const filteredBooks =
    books.filter(
      (book) =>
        (bookCategory === 'All' || book.category === bookCategory) &&
        matchesLanguage(book, bookLanguageFilter)
    )

  const filteredVideos =
    videoStories.filter(
      (video) =>
        (videoCategory === 'All' || video.category === videoCategory) &&
        matchesLanguage(video, videoLanguageFilter)
    )

  // Keep the hero focused on stories that actually have episodes to play.
  // Zero-episode titles remain visible in the catalog as Coming Soon.
  const featuredStories = searchedStories.filter(
    (story) => Array.isArray(story.episodes) && story.episodes.length > 0
  )

  useEffect(() => {
    setFeaturedIndex(0)
  }, [activeCategory, audioLanguageFilter, searchText])

  useEffect(() => {
    if (featuredStories.length < 2) return undefined

    const timer = window.setInterval(() => {
      setFeaturedIndex((current) => (current + 1) % featuredStories.length)
    }, 5200)

    return () => window.clearInterval(timer)
  }, [featuredStories.length, activeCategory, audioLanguageFilter, searchText])

  const featuredStory = featuredStories[featuredIndex] || null

  const playStoryFromHome = (story) => {
    if (!story) return
    const first = story.episodes?.find(
      (episode) =>
        episode.available !== false &&
        canAccessContent(
          episode,
          adsKeyFor(
            'episode',
            story.id,
            episode.number
          ),
          story.id
        )
    )
    if (first) {
      openPlayer(story, first)
    } else {
      alert('No playable episode available.')
    }
  }

  const submitPasswordRecovery = async (event) => {
    event.preventDefault()
    setRecoveryError('')
    setRecoveryMessage('')

    if (recoveryPassword.length < 6) {
      setRecoveryError('New password must be at least 6 characters.')
      return
    }

    if (recoveryPassword !== recoveryPasswordConfirm) {
      setRecoveryError('Passwords do not match.')
      return
    }

    if (!hasPasswordRecoveryMarker() && !user) {
      setRecoveryError('The password-recovery session is no longer active. Request a new reset email.')
      setPasswordRecoveryStatus('error')
      return
    }

    setRecoverySaving(true)
    const { error } = await supabase.auth.updateUser({
      password: recoveryPassword,
    })
    setRecoverySaving(false)

    if (error) {
      setRecoveryError(error.message)
      return
    }

    setRecoveryPassword('')
    setRecoveryPasswordConfirm('')
    setRecoveryError('')
    setRecoveryMessage('Password updated successfully. For security, this recovery session has been signed out.')
    setPasswordRecoveryStatus('success')
    setPasswordRecoveryMarker(false)

    const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' })
    if (signOutError) {
      setRecoveryMessage('Password updated successfully. You can now continue to the login screen.')
      console.warn('Password recovery session cleanup failed:', signOutError.message)
    }
  }

  const requestNewRecoveryEmail = async (event) => {
    event.preventDefault()
    setRecoveryError('')
    setRecoveryMessage('')

    const email = recoveryEmail.trim().toLowerCase()
    if (!email || !email.includes('@')) {
      setRecoveryError('Enter the email address linked to your HJ GROUPS account.')
      setPasswordRecoveryStatus('error')
      return
    }

    setRecoveryRequestSaving(true)
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: getAuthRedirectUrl({
        productionSafe: true,
        path: PASSWORD_RESET_PATH,
      }),
    })
    setRecoveryRequestSaving(false)

    if (error) {
      setRecoveryError(error.message)
      setPasswordRecoveryStatus('error')
      return
    }

    setPasswordRecoveryStatus('email-sent')
    setRecoveryMessage('A new password-reset email has been sent. Open the newest email link directly to continue.')
    setRecoveryError('')
  }

  const exitPasswordRecovery = () => {
    setPasswordRecoveryMarker(false)
    setPasswordRecoveryOpen(false)
    setPasswordRecoveryStatus('idle')
    setRecoveryPassword('')
    setRecoveryPasswordConfirm('')
    setRecoveryError('')
    setRecoveryMessage('')
    setRecoverySaving(false)
    setRecoveryRequestSaving(false)

    window.history.replaceState({}, document.title, '/')

    if (user) {
      setLoginOpen(false)
      setPage('account')
      return
    }

    setPage('home')
    setLoginOpen(true)
  }

  if (passwordRecoveryOpen) {
    const recoveryReady = passwordRecoveryStatus === 'ready'
    const recoveryProcessing = passwordRecoveryStatus === 'processing'
    const recoverySuccess = passwordRecoveryStatus === 'success'
    const canRequestNewLink = passwordRecoveryStatus === 'error' || passwordRecoveryStatus === 'email-sent'

    return (
      <div className={accountSettings.reducedMotion ? 'app reduced-motion' : 'app'}>
        <canvas
          ref={particleCanvasRef}
          className="particle-canvas"
        />

        <main className="password-reset-page">
          <section className="password-reset-card" aria-live="polite">
            <div className="auth-logo">
              <img src="/hj-groups-logo.png" alt="HJ GROUPS" />
            </div>

            <div className="eyebrow">ACCOUNT RECOVERY</div>
            <h1>Reset Your Password</h1>
            <p className="password-reset-intro">
              Use the secure recovery session from your newest HJ GROUPS password-reset email to set a new password.
            </p>

            {recoveryProcessing && (
              <div className="password-reset-state password-reset-processing">
                <strong>Checking your recovery link…</strong>
                <span>Please keep this page open while the secure session is being established.</span>
              </div>
            )}

            {recoveryReady && (
              <form className="password-reset-form" onSubmit={submitPasswordRecovery}>
                <label>
                  <span>New Password</span>
                  <PasswordInput
                    minLength={6}
                    value={recoveryPassword}
                    onChange={(event) => setRecoveryPassword(event.target.value)}
                    placeholder="At least 6 characters"
                    autoComplete="new-password"
                    required
                  />
                </label>

                <label>
                  <span>Confirm New Password</span>
                  <PasswordInput
                    minLength={6}
                    value={recoveryPasswordConfirm}
                    onChange={(event) => setRecoveryPasswordConfirm(event.target.value)}
                    placeholder="Repeat your new password"
                    autoComplete="new-password"
                    required
                  />
                </label>

                {recoveryError && (
                  <div className="account-settings-error" role="alert">{recoveryError}</div>
                )}

                <button className="primary-btn password-reset-submit" type="submit" disabled={recoverySaving}>
                  {recoverySaving ? 'Updating Password…' : 'Update Password'}
                </button>
              </form>
            )}

            {recoverySuccess && (
              <div className="password-reset-state password-reset-success">
                {recoveryMessage && <strong>{recoveryMessage}</strong>}
                <span>You can now sign in with your new password.</span>
                <button className="primary-btn" type="button" onClick={exitPasswordRecovery}>
                  Continue to Login
                </button>
              </div>
            )}

            {canRequestNewLink && (
              <>
                {recoveryError && (
                  <div className="account-settings-error" role="alert">{recoveryError}</div>
                )}
                {recoveryMessage && (
                  <div className="account-settings-status" role="status">{recoveryMessage}</div>
                )}

                <form className="password-reset-request-form" onSubmit={requestNewRecoveryEmail}>
                  <label>
                    <span>Email Address</span>
                    <input
                      type="email"
                      value={recoveryEmail}
                      onChange={(event) => setRecoveryEmail(event.target.value)}
                      placeholder="you@example.com"
                      autoComplete="email"
                      required
                    />
                  </label>
                  <button className="primary-btn" type="submit" disabled={recoveryRequestSaving}>
                    {recoveryRequestSaving ? 'Sending…' : 'Request New Reset Email'}
                  </button>
                </form>
              </>
            )}

            {!recoveryProcessing && !recoverySuccess && passwordRecoveryStatus === 'error' && (
              <p className="password-reset-helper">
                Use the newest reset email. Older or already-used links cannot be reused.
              </p>
            )}

            {!recoveryProcessing && (
              <button className="secondary-btn password-reset-exit" type="button" onClick={exitPasswordRecovery}>
                {user ? 'Back to Account' : 'Back to Login'}
              </button>
            )}
          </section>
        </main>
      </div>
    )
  }

  /* =======================================================
     RENDER
  ======================================================= */

  return (
    <div className={accountSettings.reducedMotion ? 'app reduced-motion' : 'app'}>
      <WebPushPrompt user={user} />
      {shortenerReturnError && (
        <div className="catalog-load-warning" role="status" aria-live="polite">
          <span>{shortenerReturnError}</span>
          <button type="button" className="catalog-retry-button" onClick={() => window.location.reload()}>
            Retry unlock
          </button>
        </div>
      )}
      {catalogLoadWarning && (
        <div className="catalog-load-warning" role="status" aria-live="polite">
          <span>{catalogRetryMessage || 'The story catalog is temporarily unavailable. Please try again shortly.'}</span>
          <button
            type="button"
            className="catalog-retry-button"
            onClick={retryPublicCatalog}
            disabled={catalogRetrying}
          >
            {catalogRetrying ? 'Retrying…' : 'Try again'}
          </button>
        </div>
      )}
      <canvas
        ref={
          particleCanvasRef
        }
        className="particle-canvas"
      />

      {currentEpisode?.available &&
        currentEpisode.type ===
        'audio' && (
          <audio
            ref={audioRef}
            src={currentMediaSrc || undefined}
            preload="none"
            onLoadedMetadata={
              handleLoadedMetadata
            }
            onDurationChange={handleLoadedMetadata}
            onLoadStart={handleMediaDiagnostic}
            onCanPlay={handleMediaDiagnostic}
            onPlaying={handleMediaDiagnostic}
            onWaiting={handleMediaDiagnostic}
            onStalled={handleMediaDiagnostic}
            onSuspend={handleMediaDiagnostic}
            onAbort={handleMediaDiagnostic}
            onEmptied={handleMediaDiagnostic}
            onSeeking={handleMediaDiagnostic}
            onSeeked={handleMediaDiagnostic}
            onPlay={handleMediaPlay}
            onPause={handleMediaPause}
            onTimeUpdate={
              handleTimeUpdate
            }
            onEnded={
              handleEnded
            }
            onError={handleMediaError}
          />
        )}

      {/* =====================================================
         HEADER
      ===================================================== */}

      <header className="top-header">
        <button
          className="brand-button"
          onClick={() => {
            teardownReader()
            setFullPlayer(false)

            replaceAppHistory('home')
            setPage('home')
            setSelectedStory(
              null
            )
            setSelectedBook(
              null
            )
            setSelectedVideo(
              null
            )

            window.scrollTo({
              top: 0,
              behavior:
                'smooth',
            })
          }}
        >
          <img
            src="/hj-groups-logo.png"
            alt="HJ GROUPS"
          />
        </button>

        <nav className="top-nav" aria-label="Primary navigation">
          <button className={page === 'home' ? 'active' : ''} onClick={() => navigateTopLevel('home')}>
            <span>⌂</span><small>Home</small>
          </button>

          <button className={page === 'home' ? 'active' : ''} onClick={() => {
            teardownReader()
            setFullPlayer(false)
            setSelectedStory(null)
            setSelectedBook(null)
            setSelectedVideo(null)
            setBooksModalOpen(false)
            setVideoModalOpen(false)
            replaceAppHistory('audio-list')
            setPage('home')
            requestAnimationFrame(() => {
              document.getElementById('stories')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            })
          }}>
            <span>🎧</span><small>Audio Stories</small>
          </button>

          <button className={page === 'books' ? 'active' : ''} onClick={() => navigateTopLevel('books')}>
            <span>📚</span><small>Books</small>
          </button>

          <button className={page === 'videos' ? 'active' : ''} onClick={() => navigateTopLevel('videos')}>
            <span>🎬</span><small>Videos</small>
          </button>

          <button type="button" className={page === 'vip' ? 'active' : ''} aria-current={page === 'vip' ? 'page' : undefined} onClick={() => navigateTopLevel('vip')}>
            <span>♛</span><small>VIP</small>
          </button>

          <button type="button" className={page === 'library' ? 'active' : ''} aria-current={page === 'library' ? 'page' : undefined} onClick={() => navigateTopLevel('library')}>
            <span>♡</span><small>Library</small>
          </button>

          <button type="button" className={page === 'account' ? 'active' : ''} aria-current={page === 'account' ? 'page' : undefined} onClick={() => {
            if (loggedIn) navigateTopLevel('account')
            else setLoginOpen(true)
          }}>
            <span>👤</span><small>Account</small>
          </button>

          <button className="nav-search" aria-label="Search" onClick={() => setSearchOpen((value) => !value)}>
            <span>⌕</span><small>Search</small>
          </button>
        </nav>

        <button
          className="header-account"
          onClick={() => {
            if (!loggedIn) {
              setLoginOpen(true)
              return
            }

            if (isAdmin) {
              setFullPlayer(false)
              setAdminOpen(true)
              return
            }

            navigateTopLevel('account')
          }}
        >
          {loggedIn
            ? isAdmin
              ? '👑Admin'
              : 'Account'
            : 'Login / Signup'}
        </button>
      </header>

      {/* =====================================================
         SEARCH
      ===================================================== */}

      {searchOpen && (
        <div className="search-panel">
          <input
            autoFocus
            value={
              searchText
            }
            onChange={(
              event
            ) =>
              setSearchText(
                event.target
                  .value
              )
            }
            placeholder="Search stories..."
          />

          {searchText && (
            <div className="search-results">
              {searchedStories.length ? (
                searchedStories.map(
                  (story) => (
                    <button
                      key={
                        story.id
                      }
                      onClick={() => {
                        openStoryDetails(
                          story
                        )

                        setSearchOpen(
                          false
                        )

                        setSearchText(
                          ''
                        )
                      }}
                    >
                      <CoverImage
                        src={story.cover} coverPath={story.coverPath}
                        alt=""
                      />

                      <div>
                        <strong>
                          {
                            story.title
                          }
                        </strong>

                        <small>
                          {
                            story.genre
                          }
                        </small>
                      </div>
                    </button>
                  )
                )
              ) : (
                <p>
                  Story கிடைக்கவில்லை.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* =====================================================
         HOME
      ===================================================== */}

      {page === 'home' && (
        <main>
          {featuredStory && (
            <section className="hero-section hero-carousel" key={featuredStory.id}>
              <div className="hero-copy">
                <div className="eyebrow">FEATURED AUDIO STORY</div>
                <h1>{featuredStory.title}</h1>
                <p>{featuredStory.description || 'A new world is waiting. Press play and continue listening.'}</p>
                <div className="hero-actions">
                  <button className="primary-btn hero-primary" onClick={() => playStoryFromHome(featuredStory)}>
                    ▶ Listen Now
                  </button>
                  <button className="secondary-btn hero-secondary" onClick={() => openStoryDetails(featuredStory)}>
                    View Story
                  </button>
                </div>
                <div className="hero-meta">
                  <span>{featuredStory.genre || 'Audio Story'}</span>
                  <span>{featuredStory.episodes?.length || 0} Episodes</span>
                  <span>{featuredStory.language || 'Tamil'}</span>
                  <span className="hero-live-dot">● New Listening Experience</span>
                </div>

                {featuredStories.length > 1 && (
                  <div className="hero-carousel-dots" aria-label="Featured audio stories">
                    {featuredStories.map((story, index) => (
                      <button
                        key={story.id}
                        type="button"
                        className={index === featuredIndex ? 'active' : ''}
                        aria-label={`Show featured story ${index + 1}: ${story.title}`}
                        aria-current={index === featuredIndex ? 'true' : undefined}
                        onClick={() => setFeaturedIndex(index)}
                      />
                    ))}
                  </div>
                )}
              </div>
              <div
                className="hero-art"
                role="button"
                tabIndex={0}
                aria-label={`View story: ${featuredStory.title}`}
                onClick={() => openStoryDetails(featuredStory)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    openStoryDetails(featuredStory)
                  }
                }}
              >
                <CoverImage src={featuredStory.cover} coverPath={featuredStory.coverPath} alt={featuredStory.title} eager width={800} height={1200} sizes="(max-width: 900px) 45vw, 420px" />
                <div className="hero-art-glow" />
                <div className="hero-art-shade" />
                <div className="hero-art-caption">
                  <span>HJ GROUPS</span>
                  <strong>Now streaming</strong>
                </div>
              </div>
            </section>
          )}

          <section className="category-section">
            <div className="eyebrow">
              EXPLORE
            </div>

            <h2>
              Choose your world
            </h2>

            <div className="category-list">
              {categories.map(
                (category) => (
                  <button
                    key={
                      category
                    }
                    className={
                      activeCategory ===
                        category
                        ? 'active'
                        : ''
                    }
                    onClick={() =>
                      setActiveCategory(
                        category
                      )
                    }
                  >
                    {
                      category
                    }
                  </button>
                )
              )}
            </div>
          </section>

          <section
            id="stories"
            className="section"
          >
            <div className="section-heading">
              <div>
                <div className="eyebrow">
                  AUDIO STORIES
                </div>

                <h2>
                  Popular Audio Stories
                </h2>

                <p>
                  Enter a new world with every episode.
                </p>
              </div>

              <LanguageFilter
                value={audioLanguageFilter}
                onChange={setAudioLanguageFilter}
                label="Audio Language"
              />
            </div>

            {!catalogLoadWarning && searchedStories.length === 0 && (
              <div className="empty-state story-language-empty-state">
                <span>🌐</span>
                <h2>No audio stories found</h2>
                <p>No audio stories are available in {audioLanguageFilter}.</p>
              </div>
            )}

            <div className="story-grid">
              {searchedStories.map(
                (story) => (
                  <article
                    key={
                      story.id
                    }
                    className="story-card"
                    onClick={() =>
                      openStoryDetails(
                        story
                      )
                    }
                  >
                    <div className="story-image">
                      <CoverImage
                        src={story.cover} coverPath={story.coverPath}
                        alt={
                          story.title
                        }
                      />

                      <div className="story-overlay" />

                      <span className="story-status">
                        {contentStatusLabel(story.status)}
                      </span>

                      <button
                        className="story-play"
                        onClick={(
                          event
                        ) => {
                          event.stopPropagation()

                          const first =
                            story.episodes?.find(
                              (
                                episode
                              ) =>
                                episode.available !==
                                false &&
                                canAccessContent(
                                  episode,
                                  adsKeyFor(
                                    'episode',
                                    story.id,
                                    episode.number
                                  )
                                )
                            )

                          if (
                            first
                          ) {
                            openPlayer(
                              story,
                              first
                            )
                          } else {
                            alert(
                              'No playable episode available.'
                            )
                          }
                        }}
                      >
                        ▶
                      </button>
                    </div>

                    <div className="story-info">
                      <div className="story-meta">
                        <span>
                          {
                            story.genre
                          }
                        </span>

                        <span>
                          {
                            story
                              .episodes
                              ?.length ||
                            0
                          }{' '}
                          Episodes
                        </span>
                      </div>

                      <h3>
                        {
                          story.title
                        }
                      </h3>

                      <StoryDescription
                        description={story.description}
                        storyId={story.id}
                      />

                      <button
                        className="library-add"
                        onClick={(
                          event
                        ) => {
                          event.stopPropagation()

                          const exists =
                            library.some(
                              (
                                item
                              ) =>
                                item.id ===
                                story.id
                            )

                          if (
                            exists
                          ) {
                            removeFromLibrary(
                              story.id
                            )
                          } else {
                            addToLibrary(
                              story
                            )
                          }
                        }}
                      >
                        {library.some(
                          (
                            item
                          ) =>
                            item.id ===
                            story.id
                        )
                          ? '✓ In My Library · Remove'
                          : '+ My Library'}
                      </button>
                    </div>
                  </article>
                )
              )}
            </div>
          </section>

          <section
            id="latest"
            className="section"
          >
            <div className="eyebrow">
              LATEST
            </div>

            <h2>
              Latest Episodes
            </h2>

            <div className="latest-list">
              {latestEpisodes.map(({ story, episode }) => (
                <div
                  className="latest-item"
                  key={`${story.id}-${episode.id}`}
                >
                  <div className="latest-number">
                    {String(
                      episode.number
                    ).padStart(
                      2,
                      '0'
                    )}
                  </div>

                  <div className="latest-info">
                    <small>
                      {
                        story.title
                      }
                    </small>

                    <h3>
                      {
                        episode.title
                      }
                    </h3>
                  </div>

                  <button
                    className="latest-play"
                    onClick={() =>
                      openPlayer(
                        story,
                        episode
                      )
                    }
                  >
                    ▶
                  </button>
                </div>
              ))}
            </div>
          </section>
        </main>
      )}

      {/* =====================================================
         STORY DETAILS
      ===================================================== */}

      {page === 'story' && !selectedStory && (
        <main className="story-details-page story-details-recovery">
          <button type="button" className="back-btn" onClick={closeStoryDetails}>← Back to Stories</button>
          <div className="empty-state">
            <h2>Stories are ready</h2>
            <p>Return to the story catalogue to continue browsing.</p>
            <button type="button" className="primary-btn" onClick={closeStoryDetails}>Explore Stories</button>
          </div>
        </main>
      )}

      {page ===
        'story' &&
        selectedStory && (
          <main className="story-details-page">
            <button
              type="button"
              className="back-btn"
              onClick={
                closeStoryDetails
              }
            >
              ← Back to Stories
            </button>

            <div className="story-details-content">
              <div className="story-details-cover">
                <CoverImage
                  src={selectedStory.cover} coverPath={selectedStory.coverPath}
                  alt={
                    selectedStory.title
                  }
                />
              </div>

              <div className="story-details-info">
                <div className="eyebrow">
                  {
                    selectedStory.genre
                  }
                </div>

                <h1>
                  {
                    selectedStory.title
                  }
                </h1>

                <span className="content-status-badge story-details-status" aria-label={`Story status: ${contentStatusLabel(selectedStory.status)}`}>
                  {contentStatusLabel(selectedStory.status)}
                </span>

                <p className="story-description">
                  {
                    selectedStory.description
                  }
                </p>

                <div className="story-details-meta">
                  {
                    selectedStory
                      .episodes
                      ?.length ||
                    0
                  }{' '}
                  Episodes
                </div>

                <button
                  className="primary-btn"
                  onClick={() => {
                    const first =
                      selectedStory.episodes?.find(
                        (
                          episode
                        ) =>
                          episode.available !==
                          false &&
                          canAccessContent(
                            episode,
                            adsKeyFor(
                              'episode',
                              selectedStory.id,
                              episode.number
                            )
                          )
                      )

                    if (
                      first
                    ) {
                      openPlayer(
                        selectedStory,
                        first
                      )
                    } else {
                      alert(
                        'No playable episode available.'
                      )
                    }
                  }}
                >
                  ▶ Play Story
                </button>

                <button
                  className="secondary-btn details-library-btn"
                  onClick={() => {
                    const exists =
                      library.some(
                        (
                          item
                        ) =>
                          item.id ===
                          selectedStory.id
                      )

                    if (
                      exists
                    ) {
                      removeFromLibrary(
                        selectedStory.id
                      )
                    } else {
                      addToLibrary(
                        selectedStory
                      )
                    }
                  }}
                >
                  {library.some(
                    (
                      item
                    ) =>
                      item.id ===
                      selectedStory.id
                  )
                    ? '✓ In Library · Remove'
                    : '+ Add to My Library'}
                </button>

                <div className="details-episode-tools">
                  {(() => {
                    const allEpisodes = Array.isArray(selectedStory.episodes)
                      ? selectedStory.episodes
                      : []
                    const rangeStarts = []

                    for (let index = 0; index < allEpisodes.length; index += 50) {
                      const endExclusive = Math.min(index + 50, allEpisodes.length)
                      const firstEpisode = allEpisodes[index]
                      const lastEpisode = allEpisodes[endExclusive - 1]
                      const firstNumber = Number.isFinite(Number(firstEpisode?.number))
                        ? Number(firstEpisode.number)
                        : index + 1
                      const lastNumber = Number.isFinite(Number(lastEpisode?.number))
                        ? Number(lastEpisode.number)
                        : endExclusive
                      rangeStarts.push({
                        start: index,
                        endExclusive,
                        label: `${firstNumber}-${lastNumber}`,
                      })
                    }

                    const selectedRange =
                      rangeStarts.find((range) => range.start === storyEpisodeRangeStart) ||
                      rangeStarts[0] ||
                      null
                    const selectedRangeStart = selectedRange?.start ?? 0
                    const visibleEnd = Math.min(
                      storyEpisodeVisibleEnd,
                      selectedRange?.endExclusive ?? allEpisodes.length
                    )
                    const visibleEpisodes = allEpisodes.slice(
                      selectedRangeStart,
                      visibleEnd
                    )
                    const selectedRangeIndex = rangeStarts.findIndex(
                      (range) => range.start === selectedRangeStart
                    )
                    const nextRange =
                      selectedRangeIndex >= 0
                        ? rangeStarts[selectedRangeIndex + 1] || null
                        : null

                    return (
                      <>
                        <div
                          className="episode-range-nav"
                          aria-label="Episode ranges"
                        >
                          <select
                            className="episode-range-select"
                            aria-label="Episode ranges"
                            value={String(selectedRangeStart)}
                            onChange={(event) => {
                              const start = Number(event.target.value)
                              const range = rangeStarts.find((item) => item.start === start)
                              if (!range) return
                              setStoryEpisodeRangeStart(range.start)
                              setStoryEpisodeVisibleEnd(range.endExclusive)
                            }}
                            disabled={rangeStarts.length <= 1}
                          >
                            {rangeStarts.map((range) => (
                              <option key={range.start} value={String(range.start)}>
                                {range.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="episode-range-caption">
                          Showing episodes {selectedRange ? selectedRange.label : '0-0'} of {allEpisodes.length}
                        </div>

                        <div className="details-episodes">
                          {visibleEpisodes.map(
                            (
                              episode
                            ) => {
                              const adsKey =
                                adsKeyFor(
                                  'episode',
                                  selectedStory.id,
                                  episode.number
                                )

                              const accessible =
                                canAccessContent(
                                  episode,
                                  adsKey,
                                  selectedStory.id
                                )

                              return (
                                <button
                                  key={
                                    episode.number
                                  }
                                  onClick={() =>
                                    openPlayer(
                                      selectedStory,
                                      episode
                                    )
                                  }
                                >
                                  <span>
                                    {String(
                                      episode.number
                                    ).padStart(
                                      2,
                                      '0'
                                    )}
                                  </span>

                                  <div>
                                    <strong>
                                      {
                                        episode.title
                                      }
                                    </strong>

                                    <small>
                                      {
                                        getEpisodeAccessLabel(
                                          episode
                                        )
                                      }
                                    </small>
                                    <EpisodeUnlockCountdown adsKey={adsKey} />
                                  </div>

                                  <b>
                                    {accessible
                                      ? '▶'
                                      : '🔒'}
                                  </b>
                                </button>
                              )
                            }
                          )}
                        </div>

                        {nextRange && (
                          <button
                            type="button"
                            className="episode-load-more"
                            onClick={() => {
                              setStoryEpisodeRangeStart(nextRange.start)
                              setStoryEpisodeVisibleEnd(nextRange.endExclusive)
                            }}
                          >
                            Load More Episodes · {Math.min(
                              50,
                              nextRange.endExclusive - nextRange.start
                            )} More
                          </button>
                        )}
                      </>
                    )
                  })()}
                </div>
              </div>
            </div>
          </main>
        )}

      {/* =====================================================
         BOOK DETAILS
      ===================================================== */}

      {page ===
        'book-details' &&
        selectedBook && (
          <main className="story-details-page">
            <button
              className="back-btn"
              onClick={() => {
                goBackApp('book-details', () => {
                  const returnTarget = preDetailsPage
                  setSelectedBook(null)
                  setBooksModalOpen(false)
                  setVideoModalOpen(false)
                  setPage(
                    returnTarget === 'books-modal' || returnTarget === 'home'
                      ? 'books'
                      : returnTarget
                  )
                })
              }}
            >
              ← Back to Books
            </button>

            <div className="story-details-content">
              <div className="story-details-cover">
                <CoverImage
                  src={selectedBook.cover} coverPath={selectedBook.coverPath}
                  alt={
                    selectedBook.title
                  }
                />
              </div>

              <div className="story-details-info">
                <div className="eyebrow">
                  {
                    selectedBook.category
                  }
                </div>

                <h1>
                  {
                    selectedBook.title
                  }
                </h1>

                {selectedBook.description && (
                  <p className="story-description">
                    {
                      selectedBook.description
                    }
                  </p>
                )}

                {selectedBook.author && (
                  <p className="story-details-meta">
                    By{' '}
                    {
                      selectedBook.author
                    }
                  </p>
                )}

                <div className="story-details-meta">
                  {selectedBook.type?.toUpperCase()}{' '}
                  ·{' '}
                  {accessLabel(
                    selectedBook,
                    {
                      isAdmin,
                    }
                  )}
                </div>

                <button
                  className="primary-btn"
                  onClick={() =>
                    startReadingBook(
                      selectedBook
                    )
                  }
                >
                  📖Read
                </button>

                <button
                  className="secondary-btn"
                  onClick={() =>
                    startReadAloudForBook(
                      selectedBook
                    )
                  }
                >
                  🔊Read Aloud
                </button>

                <button
                  className="secondary-btn details-library-btn"
                  onClick={() =>
                    toggleBookLibrary(
                      selectedBook
                    )
                  }
                >
                  {bookLibrary.some(
                    (
                      item
                    ) =>
                      item.id ===
                      selectedBook.id
                  )
                    ? '✓ In Library · Remove'
                    : '+ Add to My Library'}
                </button>
              </div>
            </div>
          </main>
        )}

      {/* =====================================================
         VIDEO DETAILS
      ===================================================== */}

      {page ===
        'video-details' &&
        selectedVideo && (
          <main className="story-details-page">
            <button
              className="back-btn"
              onClick={() => {
                goBackApp('video-details', () => {
                  const returnTarget = preDetailsPage
                  setSelectedVideo(null)
                  setVideoModalOpen(false)
                  setBooksModalOpen(false)
                  setPage(
                    returnTarget === 'videos-modal' || returnTarget === 'home'
                      ? 'videos'
                      : returnTarget
                  )
                })
              }}
            >
              ← Back to Videos
            </button>

            <div className="story-details-content">
              <div className="story-details-cover">
                <CoverImage
                  src={selectedVideo.cover} coverPath={selectedVideo.coverPath}
                  alt={
                    selectedVideo.title
                  }
                />
              </div>

              <div className="story-details-info">
                <div className="eyebrow">
                  {
                    selectedVideo.category
                  }
                </div>

                <h1>
                  {
                    selectedVideo.title
                  }
                </h1>

                <div className="story-details-meta">
                  {
                    selectedVideo
                      .episodes
                      ?.length ||
                    0
                  }{' '}
                  Episode(s) ·{' '}
                  {accessLabel(
                    selectedVideo,
                    {
                      isAdmin,
                    }
                  )}
                </div>

                <button
                  className="primary-btn"
                  onClick={() => {
                    const first =
                      selectedVideo.episodes?.find(
                        (
                          episode
                        ) =>
                          episode.available !==
                          false &&
                          canAccessContent(
                            episode,
                            adsKeyFor(
                              'video-episode',
                              selectedVideo.id,
                              episode.number
                            ),
                            selectedVideo.id
                          )
                      )

                    if (
                      first
                    ) {
                      openPlayer(
                        selectedVideo,
                        first
                      )
                    } else {
                      alert(
                        'No playable episode available.'
                      )
                    }
                  }}
                >
                  ▶ Play
                </button>

                <div className="details-episodes">
                  {selectedVideo.episodes?.map(
                    (
                      episode
                    ) => {
                      const adsKey =
                        adsKeyFor(
                          'video-episode',
                          selectedVideo.id,
                          episode.number
                        )

                      const accessible =
                        canAccessContent(
                          episode,
                          adsKey,
                          selectedVideo.id
                          )

                      return (
                        <button
                          key={
                            episode.number
                          }
                          onClick={() =>
                            openPlayer(
                              selectedVideo,
                              episode
                            )
                          }
                        >
                          <span>
                            {String(
                              episode.number
                            ).padStart(
                              2,
                              '0'
                            )}
                          </span>

                          <div>
                            <strong>
                              {
                                episode.title
                              }
                            </strong>

                            <small>
                              {
                                getEpisodeAccessLabel(
                                  episode
                                )
                              }
                            </small>
                            <EpisodeUnlockCountdown adsKey={adsKey} />
                          </div>

                          <b>
                            {accessible
                              ? '▶'
                              : '🔒'}
                          </b>
                        </button>
                      )
                    }
                  )}
                </div>
              </div>
            </div>
          </main>
        )}

      {/* =====================================================
         BOOKS — FULL PAGE
      ===================================================== */}

      {page === 'books' && (
        <main className="media-catalog-page">
          <section className="media-catalog-hero">
            <div>
              <div className="eyebrow">HJ GROUPS • BOOKS</div>
              <h1>📚 Books</h1>
              <p>Read your favourite stories as PDF and EPUB books in one place.</p>
            </div>
            <span className="media-count-chip">{filteredBooks.length} Books</span>
          </section>

          <section className="media-catalog-content">
            <div className="media-catalog-toolbar">
              <div className="library-categories media-category-list">
                {bookCategories.map((cat) => (
                  <button
                    key={cat}
                    className={bookCategory === cat ? 'active' : ''}
                    onClick={() => setBookCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <LanguageFilter
                value={bookLanguageFilter}
                onChange={setBookLanguageFilter}
                label="Book Language"
              />
            </div>

            {filteredBooks.length ? (
              <div className="library-grid media-catalog-grid">
                {filteredBooks.map((book) => (
                  <button
                    key={book.id}
                    className="library-card media-catalog-card"
                    onClick={() => openBook(book)}
                  >
                    <span className="library-card-type">
                      {accessLabel(book, { isAdmin }).toUpperCase()}
                    </span>
                    <div className="media-catalog-cover">
                      <CoverImage src={book.cover} coverPath={book.coverPath} alt={book.title} />
                      <span className="content-status-badge">{contentStatusLabel(book.status)}</span>
                    </div>
                    <strong>{book.title}</strong>
                    <small>{book.author || book.category || 'Book'}</small>
                  </button>
                ))}
              </div>
            ) : !catalogLoadWarning ? (
              <div className="empty-state library-empty-state media-catalog-empty">
                <span>📚</span>
                <h2>No books available</h2>
                <p>Books will appear here when they are added.</p>
              </div>
            ) : null}
          </section>
        </main>
      )}

      {/* =====================================================
         VIDEOS — FULL PAGE
      ===================================================== */}

      {page === 'videos' && (
        <main className="media-catalog-page">
          <section className="media-catalog-hero">
            <div>
              <div className="eyebrow">HJ GROUPS • VIDEO STORIES</div>
              <h1>🎬 Video Stories</h1>
              <p>Explore your video stories and continue watching from one full-screen catalogue.</p>
            </div>
            <span className="media-count-chip">{filteredVideos.length} Videos</span>
          </section>

          <section className="media-catalog-content">
            <div className="media-catalog-toolbar">
              <div className="library-categories media-category-list">
                {videoCategories.map((cat) => (
                  <button
                    key={cat}
                    className={videoCategory === cat ? 'active' : ''}
                    onClick={() => setVideoCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <LanguageFilter
                value={videoLanguageFilter}
                onChange={setVideoLanguageFilter}
                label="Video Language"
              />
            </div>

            {filteredVideos.length ? (
              <div className="library-grid media-catalog-grid">
                {filteredVideos.map((story) => (
                  <button
                    key={story.id}
                    className="library-card media-catalog-card"
                    onClick={() => {
                      setPreDetailsPage(videoModalOpen ? 'videos-modal' : 'videos')
                      pushAppHistory('video-details', { hjGroupsVideoId: story ? story.id : null })
                      setVideoModalOpen(false)
                      setBooksModalOpen(false)
                      setSelectedVideo(story)
                      setPage('video-details')
                      window.scrollTo({ top: 0, behavior: 'smooth' })
                    }}
                  >
                    <span className="library-card-type">
                      {accessLabel(story, { isAdmin }).toUpperCase()}
                    </span>
                    <div className="media-catalog-cover">
                      <CoverImage src={story.cover} coverPath={story.coverPath} alt={story.title} />
                      <span className="content-status-badge">{contentStatusLabel(story.status)}</span>
                      <span className="media-catalog-play">▶</span>
                    </div>
                    <strong>{story.title}</strong>
                    <small>{story.category || 'Video Story'}</small>
                  </button>
                ))}
              </div>
            ) : !catalogLoadWarning ? (
              <div className="empty-state library-empty-state media-catalog-empty">
                <span>🎬</span>
                <h2>No video stories available</h2>
                <p>Video stories will appear here when they are added.</p>
              </div>
            ) : null}
          </section>
        </main>
      )}

      {/* =====================================================
         LIBRARY
      ===================================================== */}

      {page ===
        'library' && (
          <main className="account-page library-page">
            <div className="library-page-head">
              <div>
                <div className="eyebrow">MY LIBRARY</div>
                <h1>Your Library</h1>
                <p>Keep your listening, reading and watching in one place.</p>
              </div>
              <span className="library-count-chip">
                {libraryTab === 'audio'
                  ? library.length
                  : libraryTab === 'books'
                    ? bookLibrary.length
                    : videoStories.length} items
              </span>
            </div>

            <div className="library-page-tabs" role="tablist" aria-label="Library categories">
              <button
                className={libraryTab === 'audio' ? 'active' : ''}
                onClick={() => setLibraryTab('audio')}
              >
                🎧 Audio Stories
              </button>
              <button
                className={libraryTab === 'books' ? 'active' : ''}
                onClick={() => setLibraryTab('books')}
              >
                📚 Books
              </button>
              <button
                className={libraryTab === 'videos' ? 'active' : ''}
                onClick={() => setLibraryTab('videos')}
              >
                🎬 Videos
              </button>
            </div>

            {libraryTab === 'audio' && (
              <>
                {library.length === 0 ? (
                  <div className="empty-state library-empty-state">
                    <span>🎧</span>
                    <h2>Your audio library is empty</h2>
                    <p>Save an audio story and it will appear here for quick access.</p>
                    <button
                      className="primary-btn"
                      onClick={() => {
                        setPage('home')
                        requestAnimationFrame(() =>
                          document.getElementById('stories')?.scrollIntoView({
                            behavior: 'smooth',
                            block: 'start',
                          })
                        )
                      }}
                    >
                      Explore Audio Stories
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="library-page-subhead">
                      <div>
                        <small>CONTINUE LISTENING</small>
                        <h2>Saved Audio Stories</h2>
                      </div>
                    </div>
                    <div className="story-grid">
                      {library.map((story) => (
                        <article key={story.id} className="story-card">
                          <div
                            className="story-image"
                            onClick={() => openStoryDetails(story)}
                          >
                            <CoverImage src={story.cover} coverPath={story.coverPath} alt={story.title} />
                            <div className="story-overlay" />
                            <span className="story-status">Saved</span>
                            <button
                              className="story-play"
                              onClick={(event) => {
                                event.stopPropagation()
                                playStoryFromHome(story)
                              }}
                            >
                              ▶
                            </button>
                          </div>
                          <div className="story-info">
                            <div className="story-meta">
                              <span>{story.genre || 'Audio Story'}</span>
                              <span>{story.episodes?.length || 0} Episodes</span>
                            </div>
                            <h3>{story.title}</h3>
                            <button
                              className="library-add"
                              onClick={() => removeFromLibrary(story.id)}
                            >
                              Remove from Library
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}

            {libraryTab === 'books' && (
              <>
                <div className="library-page-subhead">
                  <div>
                    <small>YOUR BOOKS</small>
                    <h2>Saved Books</h2>
                  </div>
                </div>
                {bookLibrary.length ? (
                  <div className="library-grid">
                    {bookLibrary.map((book) => (
                      <button
                        key={book.id}
                        className="library-card"
                        onClick={() => openReaderForBook(book)}
                      >
                        <span className="library-card-type">BOOK</span>
                        <CoverImage src={book.cover} coverPath={book.coverPath} alt={book.title} />
                        <strong>{book.title}</strong>
                        <small>{book.author || book.category || 'Book'}</small>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="empty-state library-empty-state">
                    <span>📚</span>
                    <h2>Your book library is empty</h2>
                    <p>Save books from the Books section to find them here.</p>
                    <button
                      className="primary-btn"
                      onClick={() => { setBooksModalOpen(false); setPage('books'); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
                    >
                      Browse Books
                    </button>
                  </div>
                )}
              </>
            )}

            {libraryTab === 'videos' && (
              <>
                <div className="library-page-subhead">
                  <div>
                    <small>VIDEO STORIES</small>
                    <h2>Browse Video Stories</h2>
                  </div>
                  <button className="secondary-btn" onClick={() => { setVideoModalOpen(false); setPage('videos'); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>
                    Open Videos
                  </button>
                </div>
                {filteredVideos.length ? (
                  <div className="library-grid">
                    {filteredVideos.map((video) => (
                      <button
                        key={video.id}
                        className="library-card"
                        onClick={() => {
                          setPreDetailsPage('library')
                           pushAppHistory('video-details', { hjGroupsVideoId: video ? video.id : null })
                           setSelectedVideo(video)
                           setPage('video-details')
                        }}
                      >
                        <span className="library-card-type">
                          {accessLabel(video, { isAdmin }).toUpperCase()}
                        </span>
                        <CoverImage src={video.cover} coverPath={video.coverPath} alt={video.title} />
                        <strong>{video.title}</strong>
                        <small>{video.category || 'Video Story'}</small>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="empty-state library-empty-state">
                    <span>🎬</span>
                    <h2>No video stories yet</h2>
                    <p>Video stories added by the admin will appear here.</p>
                  </div>
                )}
              </>
            )}
          </main>
        )}

      {/* =====================================================
         VIP
      ===================================================== */}

      {page === 'vip' && (
        <main className="account-page">
          <div className="eyebrow">
            VIP
          </div>

          <h1>
            {isAdmin
              ? '👑Admin VIP'
              : 'Purchased Stories'}
          </h1>

          {(() => {
            if (isAdmin) {
              return (
                <div className="vip-empty">
                  <div className="vip-icon">♛</div>
                  <h2>Full VIP Access</h2>
                  <p>Your admin account has unlimited VIP access.</p>
                  <button
                    className="primary-btn"
                    onClick={() => setPage('home')}
                  >
                    Explore Stories
                  </button>
                </div>
              )
            }

            const purchasedContent = [
              ...stories,
              ...books,
              ...videoStories,
            ].filter((item) => purchasedStoryIds.has(String(item.id)) || purchasedStoryIds.has(Number(item.id)))

            if (purchasedContent.length === 0) {
              return (
                <div className="vip-empty">
                  <div className="vip-icon">♛</div>
                  <h2>No purchased stories yet</h2>
                  <p>Stories you purchase will appear here.</p>
                  <button
                    className="primary-btn"
                    onClick={() => setPage('home')}
                  >
                    Explore Stories
                  </button>
                </div>
              )
            }

            return (
              <div className="story-grid">
                {purchasedContent.map((item) => (
                  <article key={item.id} className="story-card">
                    <div
                      className="story-image"
                      onClick={() => openStoryDetails(item)}
                    >
                      <CoverImage src={item.cover} coverPath={item.coverPath} alt={item.title} />
                      <div className="story-badge vip">
                        {resolveAccessType(item).includes('premium') ? 'Premium' : 'VIP'}
                      </div>
                    </div>

                    <div className="story-info">
                      <small>{item.genre || item.category || 'Story'}</small>
                      <h3>{item.title}</h3>
                      <button
                        className="library-add"
                        onClick={() => openStoryDetails(item)}
                      >
                        View Story
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )
          })()}
        </main>
      )}

      {/* =====================================================
         ACCOUNT
      ===================================================== */}

      {page === 'account' && (
        <main className="account-page">
          <div className="account-card">
            <div className="account-avatar">{isAdmin ? '👑' : '👤'}</div>

            <div className="account-card-main">
              <div className="eyebrow">ACCOUNT</div>
              <h1>{isAdmin ? 'Admin Account' : 'Welcome Back'}</h1>
              <p>{user?.user_metadata?.full_name || user?.email || user?.phone || 'Your HJ GROUPS account'}</p>
              <small>
                {user?.email || user?.phone || 'Account'}
                {user?.phone ? ' · Recovery mobile bound' : ''}
              </small>
              {isAdmin && <small>👑 VIP Access · Administrator</small>}
            </div>

            <div className="account-card-actions">
              <button className="primary-btn" onClick={openAccountSettings}>
                ⚙ Settings
              </button>
              <button className="secondary-btn" onClick={handleLogout}>
                Logout
              </button>
            </div>
          </div>

          <div className="account-quick-grid">
            <button className="account-quick-card" onClick={openAccountSettings}>
              <strong>⚙ Settings</strong>
              <span>Sleep timer · Audio · Video · TTS · Reader</span>
            </button>
            <button className="account-quick-card" onClick={openAccountSettings}>
              <strong>🛡️ Account Recovery</strong>
              <span>Password reset · Backup Google · Recovery mobile</span>
            </button>
            <button className="account-quick-card" onClick={openAccountSettings}>
              <strong>📖 Book Reader</strong>
              <span>Paper/Sepia modes · Zoom · Read Aloud · Voices</span>
            </button>
          </div>
        </main>
      )}

      {page === 'account-settings' && loggedIn && (
        <AccountSettings
          user={user}
          settings={accountSettings}
          onSettingsChange={handleAccountSettingsChange}
          onBack={() => goBackApp('account-settings', () => setPage('account'))}
          onSleepTimer={startSleepTimer}
          onApplyPlayerSettings={applyAccountPlayerSettings}
          isAdmin={isAdmin}
          supportTelegramUrl={supportTelegramUrl}
        />
      )}


      {/* =====================================================
         FOOTER
      ===================================================== */}

      <footer className="footer">
        <img
          src="/hj-groups-logo.png"
          alt="HJ GROUPS"
        />

        <p>
          © 2026 HJ GROUPS
        </p>
      </footer>

      {libraryMessage && (
        <div className="library-toast">
          {
            libraryMessage
          }
        </div>
      )}

      {mediaLoadingNotice && (
        <div className="media-loading-toast" role="status" aria-live="polite">
          <span className="media-loading-spinner" aria-hidden="true" />
          <span>{mediaLoadingNotice}</span>
        </div>
      )}

      {/* =====================================================
         MINI PLAYER
      ===================================================== */}

      {nowPlaying &&
        !(
          nowPlaying.kind ===
            'episode'
            ? fullPlayer
            : readerOpen
        ) && (
          <div className="mini-player">
            <CoverImage
              src={nowPlaying.cover} coverPath={nowPlaying.coverPath}
              alt=""
              className="mini-cover"
              onClick={
                expandNowPlaying
              }
            />

            <div
              className="mini-info"
              onClick={
                expandNowPlaying
              }
            >
              <small>
                {nowPlaying.kind ===
                  'readaloud'
                  ? 'READ ALOUD'
                  : 'NOW PLAYING'}
              </small>

              <strong>
                {
                  nowPlaying.title
                }
              </strong>

              <span>
                {
                  nowPlaying.subtitle
                }
              </span>
              {nowPlaying.kind === 'episode' && currentEpisode && <VipAccessCountdown hasVipAccess={hasVipAccess} vipAccessExpiresAt={vipAccessExpiresAt} contentGrants={temporaryContentGrants} contentType={currentEpisode.type === 'video' ? 'video' : 'audio'} storyId={currentStory?.id} episodeNumber={currentEpisode.number ?? currentEpisode.episode_number} />}
            </div>

            <button
              className="mini-control"
              onClick={
                nowPlaying.kind ===
                  'episode'
                  ? previousEpisode
                  : readerPrevious
              }
            >
              ⏮
            </button>

            <button
              className="mini-play"
              onClick={
                togglePlayback
              }
            >
              {(
                nowPlaying.kind ===
                  'episode'
                  ? isPlaying
                  : isReading
              )
                ? '❚❚'
                : '▶'}
            </button>

            <button
              className="mini-control"
              onClick={
                nowPlaying.kind ===
                  'episode'
                  ? nextEpisode
                  : readerNext
              }
            >
              ⏭
            </button>

            <div className="mini-progress">
              {nowPlaying.kind ===
                'episode' ? (
                <>
                  <input
                    type="range"
                    min="0"
                    max={
                      duration ||
                      0
                    }
                    value={
                      currentTime
                    }
                    step="0.1"
                    onChange={
                      changeProgress
                    }
                  />

                  <span>
                    {
                      formatTime(
                        currentTime
                      )
                    }{' '}
                    /{' '}
                    {
                      formatTime(
                        duration
                      )
                    }
                  </span>
                </>
              ) : (
                <>
                  <div className="reader-progress">
                    <div
                      className="reader-progress-bar"
                      style={{
                        width: `${readAloudProgress}%`,
                      }}
                    />
                  </div>

                  <span>
                    {Math.round(
                      readAloudProgress
                    )}
                    %
                  </span>
                </>
              )}
            </div>

            <button
              className="mini-expand"
              onClick={
                expandNowPlaying
              }
            >
              ⛶
            </button>

            <button
              className="mini-close"
              onClick={
                closeNowPlaying
              }
            >
              ✕
            </button>
          </div>
        )}

      {/* =====================================================
         FULL PLAYER
      ===================================================== */}

      {playerOpen &&
        currentStory &&
        currentEpisode &&
        (
          <div className={`player-overlay${fullPlayer ? '' : ' player-overlay-hidden'}`}>
            <div className="full-player">
              <div className="player-top">
                <button
                  type="button"
                  onClick={() => goBackApp(
                    currentEpisode?.type === 'video' ? 'video-player' : 'audio-player',
                    () => setFullPlayer(false)
                  )}
                  title="Back to the page underneath the player"
                  aria-label="Back to the page underneath the player"
                >
                  ← Back
                </button>

                <strong>
                  HJ GROUPS
                </strong>

                <div className="player-top-actions">
                  <button
                    type="button"
                    className="player-minimize"
                    onClick={() => setFullPlayer(false)}
                    aria-label="Minimize player"
                    title="Minimize player"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="player-lock-toggle"
                    onClick={() => setPlayerLocked((locked) => !locked)}
                    aria-pressed={playerLocked}
                    aria-label={playerLocked ? 'Unlock player controls' : 'Lock player controls'}
                    title={playerLocked ? 'Unlock player controls' : 'Lock player controls'}
                  >
                    {playerLocked ? '🔓 Unlock' : '🔒 Lock'}
                  </button>
                  <button
                    type="button"
                    onClick={closePlayer}
                    aria-label="Close player"
                  >
                    ✕
                  </button>
                </div>
              </div>

              <div className="player-layout">
                <div className="player-main">
                  {currentEpisode.type ===
                    'video' ? (
                    <video
                      ref={
                        videoRef
                      }
                      className="main-video"
                      src={currentMediaSrc || undefined}
                      preload={accountSettings.dataSaver ? 'metadata' : 'auto'}
                      controls
                      controlsList="nodownload noplaybackrate"
                      disablePictureInPicture
                      onContextMenu={(event) => event.preventDefault()}
                      autoPlay
                      onLoadedMetadata={
                        handleLoadedMetadata
                      }
                      onTimeUpdate={
                        handleTimeUpdate
                      }
                      onEnded={
                        handleEnded
                      }
                      onError={handleMediaError}
                    />
                  ) : (
                    <CoverImage
                      className="player-cover-large"
                      src={currentStory.cover} coverPath={currentStory.coverPath}
                      alt=""
                    />
                  )}

                  <div className="eyebrow">
                    NOW PLAYING
                  </div>

                  <h1>
                    {
                      currentStory.title
                    }
                  </h1>

                  <p>
                    {
                      currentEpisode.title
                    }
                  </p>
                  <VipAccessCountdown hasVipAccess={hasVipAccess} vipAccessExpiresAt={vipAccessExpiresAt} contentGrants={temporaryContentGrants} contentType={currentEpisode.type === 'video' ? 'video' : 'audio'} storyId={currentStory?.id} episodeNumber={currentEpisode.number ?? currentEpisode.episode_number} />

                  {currentEpisode.type ===
                    'audio' && (
                      <>
                        <div className="progress">
                          <span>
                            {
                              formatTime(
                                currentTime
                              )
                            }
                          </span>

                          <input
                            type="range"
                            min="0"
                            max={
                              duration ||
                              0
                            }
                            value={
                              currentTime
                            }
                            step="0.1"
                            onChange={
                              changeProgress
                            }
                          />

                          <span>
                            {
                              formatTime(
                                duration
                              )
                            }
                          </span>
                        </div>

                        <div className="main-controls">
                          <button
                            onClick={() =>
                              seek(-15)
                            }
                          >
                            ↶
                            <small>
                              15
                            </small>
                          </button>

                          <button
                            onClick={
                              previousEpisode
                            }
                          >
                            ⏮
                          </button>

                          <button
                            className="big-play"
                            onClick={
                              togglePlay
                            }
                          >
                            {isPlaying
                              ? '❚❚'
                              : '▶'}
                          </button>

                          <button
                            onClick={
                              nextEpisode
                            }
                          >
                            ⏭
                          </button>

                          <button
                            onClick={() =>
                              seek(30)
                            }
                          >
                            <small>
                              30
                            </small>
                            ↷
                          </button>
                        </div>

                        <div className="player-options">
                          <select
                            value={
                              speed
                            }
                            onChange={(
                              event
                            ) =>
                              changeSpeed(
                                Number(
                                  event
                                    .target
                                    .value
                                )
                              )
                            }
                          >
                            <option value="0.5">
                              0.5x
                            </option>
                            <option value="0.75">
                              0.75x
                            </option>
                            <option value="1">
                              1x
                            </option>
                            <option value="1.25">
                              1.25x
                            </option>
                            <option value="1.5">
                              1.5x
                            </option>
                            <option value="2">
                              2x
                            </option>
                          </select>

                          <select
                            value={
                              sleepMinutes
                            }
                            onChange={(
                              event
                            ) =>
                              startSleepTimer(
                                Number(
                                  event
                                    .target
                                    .value
                                )
                              )
                            }
                          >
                            <option value="0">
                              😴Sleep Off
                            </option>
                            <option value="5">
                              5 min
                            </option>
                            <option value="10">
                              10 min
                            </option>
                            <option value="15">
                              15 min
                            </option>
                            <option value="30">
                              30 min
                            </option>
                            <option value="45">
                              45 min
                            </option>
                            <option value="60">
                              60 min
                            </option>
                          </select>
                        </div>

                        <div className="volume">
                          <span>
                            🔊
                          </span>

                          <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.01"
                            value={
                              volume
                            }
                            onChange={
                              changeVolume
                            }
                          />
                        </div>
                      </>
                    )}
                </div>

                <aside className="episode-sidebar">
                  <div className="eyebrow">
                    {
                      currentStory.genre ||
                      currentStory.category
                    }
                  </div>

                  <h2>
                    Episodes
                  </h2>

                  <p>
                    Select an episode
                  </p>

                  <div className="episode-list">
                    {[
                      ...(
                        currentStory.episodes ||
                        []
                      ),
                    ]
                      .slice()
                      .reverse()
                      .map(
                        (
                          episode
                        ) => {
                          const adsKey =
                            adsKeyFor(
                              episode.type ===
                                'video'
                                ? 'video-episode'
                                : 'episode',
                              currentStory.id,
                              episode.number
                            )

                          const accessible =
                            canAccessContent(
                              episode,
                              adsKey,
                              currentStory.id
                              )

                          return (
                            <button
                              key={
                                episode.number
                              }
                              className={
                                currentEpisode.number ===
                                  episode.number
                                  ? 'selected'
                                  : ''
                              }
                              onClick={() =>
                                selectEpisode(
                                  episode
                                )
                              }
                            >
                              <span>
                                {String(
                                  episode.number
                                ).padStart(
                                  2,
                                  '0'
                                )}
                              </span>

                              <div>
                                <strong>
                                  {
                                    episode.title
                                  }
                                </strong>

                                <small>
                                  {
                                    getEpisodeAccessLabel(
                                      episode
                                    )
                                  }
                                </small>
                                <EpisodeUnlockCountdown adsKey={adsKey} />
                              </div>

                              <b>
                                {accessible
                                  ? '▶'
                                  : '🔒'}
                              </b>
                            </button>
                          )
                        }
                      )}
                  </div>
                </aside>
              </div>

              {playerLocked && (
                <div className="player-lock-shield" role="dialog" aria-modal="false" aria-label="Player controls locked">
                  <div className="player-lock-card">
                    <span aria-hidden="true">🔒</span>
                    <strong>Player locked</strong>
                    <small>Touch controls are protected while playback continues.</small>
                    <button type="button" onClick={() => setPlayerLocked(false)}>🔓 Unlock</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

      {/* =====================================================
         BOOK MODAL
      ===================================================== */}

      {booksModalOpen && (
        <div className="library-overlay">
          <div className="library-window">
            <div className="library-header">
              <strong>
                📚Books
              </strong>

              <button
                onClick={() =>
                  setBooksModalOpen(
                    false
                  )
                }
              >
                ✕
              </button>
            </div>

            <div className="library-categories">
              {bookCategories.map(
                (cat) => (
                  <button
                    key={cat}
                    className={
                      bookCategory ===
                        cat
                        ? 'active'
                        : ''
                    }
                    onClick={() =>
                      setBookCategory(
                        cat
                      )
                    }
                  >
                    {cat}
                  </button>
                )
              )}
            </div>

            <div className="library-grid">
              {filteredBooks.length ? (
                filteredBooks.map(
                  (
                    book
                  ) => (
                    <button
                      key={
                        book.id
                      }
                      className="library-card"
                      onClick={() =>
                        openBook(
                          book
                        )
                      }
                    >
                      <span className="library-card-type">
                        {accessLabel(
                          book,
                          {
                            isAdmin,
                          }
                        ).toUpperCase()}
                      </span>

                      <CoverImage
                        src={book.cover} coverPath={book.coverPath}
                        alt={
                          book.title
                        }
                      />

                      <strong>
                        {
                          book.title
                        }
                      </strong>

                      <small>
                        {
                          book.category
                        }
                      </small>
                    </button>
                  )
                )
              ) : (
                <p className="library-empty">
                  No books in this category yet.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================
         VIDEO MODAL
      ===================================================== */}

      {videoModalOpen && (
        <div className="library-overlay">
          <div className="library-window">
            <div className="library-header">
              <strong>
                🎬Video Stories
              </strong>

              <button
                onClick={() =>
                  setVideoModalOpen(
                    false
                  )
                }
              >
                ✕
              </button>
            </div>

            <div className="library-categories">
              {videoCategories.map(
                (cat) => (
                  <button
                    key={cat}
                    className={
                      videoCategory ===
                        cat
                        ? 'active'
                        : ''
                    }
                    onClick={() =>
                      setVideoCategory(
                        cat
                      )
                    }
                  >
                    {cat}
                  </button>
                )
              )}
            </div>

            <div className="library-grid">
              {filteredVideos.length ? (
                filteredVideos.map(
                  (
                    story
                  ) => (
                    <button
                      key={
                        story.id
                      }
                      className="library-card"
                      onClick={() => {
                        setPreDetailsPage(
                          videoModalOpen ? 'videos-modal' : (page === 'videos' ? 'videos' : page)
                        )
                        pushAppHistory('video-details', { hjGroupsVideoId: story ? story.id : null })

                        setVideoModalOpen(false)
                        setBooksModalOpen(false)

                        setSelectedVideo(
                          story
                        )

                        setPage(
                          'video-details'
                        )
                      }}
                    >
                      <span className="library-card-type">
                        {accessLabel(
                          story,
                          {
                            isAdmin,
                          }
                        ).toUpperCase()}
                      </span>

                      <CoverImage
                        src={story.cover} coverPath={story.coverPath}
                        alt={
                          story.title
                        }
                      />

                      <strong>
                        {
                          story.title
                        }
                      </strong>

                      <small>
                        {
                          story.category
                        }
                      </small>
                    </button>
                  )
                )
              ) : (
                <p className="library-empty">
                  No videos in this category yet.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================
         LOGIN
      ===================================================== */}

      {loginOpen && (
        <div className="login-overlay">
          <Auth
            onBack={() =>
              setLoginOpen(
                false
              )
            }
          />
        </div>
      )}

      {/* =====================================================
         ADS
      ===================================================== */}

      {adModalOpen && (
        <AdUnlockModal
          onClose={handleAdCancel}
          onUnlock={handleProviderUnlock}
          providerLabel={adProviderOptions[0]?.label || 'Unlock'}
          unlockPreview={adUnlockPreview}
          providerOptions={adProviderOptions}
        />
      )}

      {paymentTarget && (
        <PaymentModal
          target={paymentTarget}
          onClose={() => setPaymentTarget(null)}
        />
      )}

      {/* =====================================================
         ADMIN
      ===================================================== */}

      {adminOpen && (
        <div className="login-overlay admin-overlay">
          <AdminPanel
            stories={adminPanelStories}
            books={books}
            videoStories={
              videoStories
            }
            onClose={closeAdminPanel}
            onAddStory={
              addStory
            }
            onUpdateStory={
              updateStory
            }
            onAddEpisode={
              addEpisodeToStory
            }
            onUpdateEpisode={
              updateEpisode
            }
            onDeleteEpisode={
              deleteEpisode
            }
            onDeleteStory={
              deleteAdminStory
            }
            onRefreshContent={
              refreshTelegramContent
            }
            onAddBook={
              addBook
            }
            onUpdateBook={
              updateBook
            }
            onDeleteBook={
              deleteAdminBook
            }
            onAddVideo={
              addVideoStory
            }
            onUpdateVideo={
              updateVideoStory
            }
            onAddVideoEpisode={
              addVideoEpisode
            }
            onUpdateVideoEpisode={
              updateVideoEpisode
            }
            onDeleteVideoEpisode={
              deleteVideoEpisode
            }
            onDeleteVideo={
              deleteAdminVideo
            }
            adminStoryIds={
              stories.map(
                (story) =>
                  story.id
              )
            }
            adminBookIds={
              books.map(
                (book) =>
                  book.id
              )
            }
            adminVideoIds={
              videoStories.map(
                (video) =>
                  video.id
              )
            }
          />
        </div>
      )}

      {/* =====================================================
         FULL PAGE BOOK READER
      ===================================================== */}

      {readerBook && (
        <div
          ref={
            readerContainerRef
          }
          className={'reader-overlay ' + (ttsPlayerMinimized ? 'reader-controls-minimized ' : '') + (readerLocked ? 'reader-locked ' : '') + 'reader-theme-' + readerTheme + ((isReading || activePlayerKind === 'readaloud') ? ' reader-reading' : '')}
        >
          <div className="reader-window">
            {/* HEADER */}

            <div className="reader-header">
              <button
                onClick={closeReaderView}
                disabled={readerLocked}
                title="Close book reader"
                aria-label="Close book reader"
              >
                ← Close
              </button>

              <strong>
                {
                  readerBook.title
                }
              </strong>

              <div className="reader-tools">
                <button
                  className="reader-read-aloud-main"
                  onClick={readAloud}
                  disabled={readerLocked}
                  title={isReading ? 'Stop Read Aloud' : 'Start Read Aloud'}
                  aria-label={isReading ? 'Stop Read Aloud' : 'Start Read Aloud'}
                >
                  {isReading
                    ? '⏹ Stop Read Aloud'
                    : '🔊 Read Aloud'}
                </button>

                <button
                  onClick={() =>
                    setTtsSettingsOpen(
                      (value) => !value
                    )
                  }
                  disabled={readerLocked}
                  aria-expanded={ttsSettingsOpen}
                  aria-controls="hj-tts-settings"
                  title="Read Aloud settings"
                >
                  ⚙ TTS Settings
                </button>

                <button
                  onClick={() =>
                    setChapterPanelOpen(
                      (value) =>
                        !value
                    )
                  }
                  disabled={readerLocked}
                >
                  ☰ Chapters
                </button>

                <button
                  onClick={toggleReaderFullscreen}
                  disabled={readerLocked}
                >
                  {readerFullscreen
                    ? '⤡ Exit Fullscreen'
                    : '⛶ Fullscreen'}
                </button>

                <button
                  onClick={minimizeTtsPlayer}
                  disabled={readerLocked || activePlayerKind !== 'readaloud'}
                  title="Minimize the Read Aloud player"
                  aria-label="Minimize the Read Aloud player"
                >
                  ▾ Minimize
                </button>

                <button
                  onClick={toggleReaderLock}
                  aria-pressed={readerLocked}
                  title={readerLocked ? 'Unlock reading controls' : 'Lock reading screen'}
                >
                  {readerLocked
                    ? '🔓 Unlock'
                    : '🔒 Lock'}
                </button>
              </div>

              {ttsSettingsOpen && !readerLocked && (
                <div
                  id="hj-tts-settings"
                  className="hj-tts-settings"
                  role="dialog"
                  aria-label="Read Aloud settings"
                >
                  <div className="hj-tts-settings-head">
                    <div>
                      <strong>Read Aloud Settings</strong>
                      <small>Voice preferences apply to the next TTS chunk.</small>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTtsSettingsOpen(false)}
                      aria-label="Close TTS settings"
                    >
                      ✕
                    </button>
                  </div>

                  <label>
                    <span>Tamil voice</span>
                    <select
                      value={ttsSettings.tamilVoice}
                      onChange={(event) =>
                        updateTtsSetting(
                          'tamilVoice',
                          event.target.value
                        )
                      }
                    >
                      <option value="ta-IN-PallaviNeural">Pallavi</option>
                      <option value="ta-IN-ValluvarNeural">Valluvar</option>
                    </select>
                  </label>

                  <label>
                    <span>English (India) voice</span>
                    <select
                      value={ttsSettings.englishVoice}
                      onChange={(event) =>
                        updateTtsSetting(
                          'englishVoice',
                          event.target.value
                        )
                      }
                    >
                      <option value="en-IN-NeerjaNeural">Neerja</option>
                      <option value="en-IN-PrabhatNeural">Prabhat</option>
                    </select>
                  </label>
                </div>
              )}

              {!readerLocked && (
                <div className="reader-theme-picker" aria-label="Reader appearance">
                  <span>Appearance</span>
                  {[
                    ['dark', 'Dark'],
                    ['paper', 'Paper'],
                    ['sepia', 'Sepia'],
                    ['night', 'Night Blue'],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={readerTheme === value ? 'active' : ''}
                      onClick={() => {
                        setReaderTheme(value)
                        handleAccountSettingsChange({
                          ...accountSettings,
                          readerTheme: value,
                        })
                      }}
                      aria-pressed={readerTheme === value}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/*
              CHAPTERS (left) + READER BODY (center)
              rendered as one row so chapters sit
              persistently on the left on desktop,
              while still collapsing to an overlay
              drawer on narrow/mobile screens via CSS.
            */}

            <div className="reader-middle">

              {/* CHAPTER PANEL */}

              {chapterPanelOpen && (
                <div className="reader-chapter-panel">
                  <div className="reader-chapter-header">
                    <strong>
                      {readerType ===
                        'pdf'
                        ? 'PDF Bookmarks / Outline'
                        : 'EPUB Chapters / TOC'}
                    </strong>

                    <button
                      onClick={() =>
                        setChapterPanelOpen(
                          false
                        )
                      }
                    >
                      ✕
                    </button>
                  </div>

                  <div className="reader-chapter-list">
                    {readerType ===
                      'pdf' ? (
                      pdfOutline.length ? (
                        pdfOutline.map(
                          (
                            item
                          ) => (
                            <button
                              key={
                                item.id
                              }
                              className="reader-chapter-item"
                              style={{
                                paddingLeft:
                                  `${12 + item.level * 18}px`,
                              }}
                              onClick={() =>
                                jumpToPdfChapter(
                                  item
                                )
                              }
                            >
                              <span>
                                {item.page
                                  ? `Page ${item.page}`
                                  : '↳'}
                              </span>

                              <strong>
                                {
                                  item.title
                                }
                              </strong>
                            </button>
                          )
                        )
                      ) : (
                        <div className="reader-chapter-empty">
                          This PDF does not contain a bookmark/outline.
                        </div>
                      )
                    ) : epubToc.length ? (
                      epubToc.map(
                        (
                          item,
                          index
                        ) => (
                          <button
                            key={`${item.href}-${index}`}
                            className={`reader-chapter-item ${item.href &&
                              epubCurrentHref &&
                              epubCurrentHref.includes(
                                item.href.split('#')[0]
                              )
                              ? 'active'
                              : ''
                              }`}
                            style={{
                              paddingLeft:
                                `${12 + item.level * 18}px`,
                            }}
                            onClick={() =>
                              jumpToEpubChapter(
                                item
                              )
                            }
                          >
                            <strong>
                              {
                                item.label
                              }
                            </strong>
                          </button>
                        )
                      )
                    ) : (
                      <div className="reader-chapter-empty">
                        This EPUB does not contain a navigation table of contents.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* READER BODY */}

              <div
                className={`reader-body reader-body-full ${readerPageTurn ? `reader-page-turn-${readerPageTurn}` : ""}`} 
                ref={
                  readerBodyRef
                }
              >
                {readerError && (
                  <div className="reader-error">
                    <strong>
                      Reader Error
                    </strong>

                    <p>
                      {
                        readerError
                      }
                    </p>

                    <button
                      className="secondary-btn"
                      onClick={() =>
                        openReaderForBook(
                          readerBook
                        )
                      }
                    >
                      Try Again
                    </button>
                  </div>
                )}

                {!readerError &&
                  readerLoading && (
                    <div className="reader-loading">
                      <div className="reader-loading-spinner" />

                      <span>
                        Loading{' '}
                        {readerType ===
                          'pdf'
                          ? 'PDF'
                          : 'EPUB'}
                        …
                      </span>
                    </div>
                  )}

                {!readerError &&
                  !readerLoading &&
                  readerType ===
                  'pdf' &&
                  readerResolvedFile && (
                    <Document
                      file={
                        readerResolvedFile
                      }
                      options={PDF_OPTIONS}
                      loading={
                        <div className="reader-loading">
                          Loading PDF…
                        </div>
                      }
                      error={
                        <div className="reader-error">
                          {readerError || "Couldn't render this PDF."}
                        </div>
                      }
                      onLoadSuccess={
                        handlePdfLoadSuccess
                      }
                      onLoadError={(
                        error
                      ) => {
                        console.error(
                          'PDF render error:',
                          error
                        )

                        setReaderError(
                          error?.message ||
                          'Failed to render PDF.'
                        )

                        setReaderLoading(
                          false
                        )
                      }}
                    >
                      <Page
                        key={`pdf-${pdfPage}-${pdfScale}`}
                        pageNumber={
                          pdfPage
                        }
                        scale={
                          pdfScale
                        }
                        renderTextLayer
                        renderAnnotationLayer
                        onRenderSuccess={
                          handlePageRendered
                        }
                        loading={
                          <div className="reader-loading">
                            Loading page…
                          </div>
                        }
                      />
                    </Document>
                  )}

                {!readerError &&
                  readerType === 'epub' && (
                    <div
                      ref={epubContainerRef}
                      className="epub-reader epub-reader-full"
                    />
                  )}
              </div>

            </div>
            {/* end .reader-middle */}

            {readerLocked && (
              <>
                <div
                  className="reader-lock-shield"
                  aria-hidden="true"
                />
                <button
                  type="button"
                  className="reader-lock-badge"
                  onClick={toggleReaderLock}
                  aria-label="Unlock reading screen"
                >
                  🔒 Locked · Tap to Unlock
                </button>
              </>
            )}

            {/* BOTTOM READER CONTROLS */}

            <div className="reader-bottom">
              {readAloudWord && isReading && (
                <div className="reader-word-indicator" aria-live="polite">
                  {readAloudWord}
                </div>
              )}
              <div className="reader-bottom-read-aloud-row">
                <button
                  type="button"
                  className="reader-read-aloud-bottom"
                  onClick={readAloud}
                  disabled={readerLocked}
                  aria-label={isReading ? 'Stop Read Aloud' : 'Start Read Aloud'}
                >
                  {isReading ? '⏹ Stop Read Aloud' : '🔊 Read Aloud'}
                </button>
              </div>

              <div className="reader-navigation">
                <button
                  disabled={
                    readerType ===
                      'pdf'
                      ? pdfPage <=
                      1
                      : !epubReady
                  }
                  onClick={
                    readerPrevious
                  }
                >
                  ← Previous
                </button>

                {readerType ===
                  'pdf' ? (
                  <div className="reader-page-jump">
                    <label>
                      Page
                    </label>

                    <input
                      type="number"
                      min="1"
                      max={
                        pdfPages || 1
                      }
                      value={
                        pdfPageInputFocused ? pdfInputPage : pdfPage
                      }
                      inputMode="numeric"
                      className="reader-page-input"
                      onFocus={() => {
                        setPdfPageInputFocused(true)
                        setPdfInputPage(String(pdfPage))
                      }}
                      onBlur={() => {
                        setPdfPageInputFocused(false)
                        setPdfInputPage('')
                      }}
                      onChange={(
                        event
                      ) => {
                        setPdfInputPage(event.target.value.replace(/\\D/g, ''))
                      }}
                      onKeyDown={(
                        event
                      ) => {
                        if (
                          event.key ===
                          'Enter'
                        ) {
                          const val = parseInt(pdfInputPage, 10)
                          if (Number.isFinite(val)) {
                            const target = clamp(val, 1, pdfPages || 1)
                            requestBookPageAccess(target, () => {
                              animateReaderTurn(target >= pdfPage ? 'next' : 'prev', () => setPdfPage(target))
                            })
                          }
                          setPdfInputPage('')
                        }
                      }}
                    />

                    <span>
                      {' / '}
                      {pdfPages ||
                        '—'}
                    </span>

                    <button
                      type="button"
                      className="reader-page-go"
                      onClick={() => {
                        const val = parseInt(pdfInputPage, 10)
                        if (Number.isFinite(val)) {
                          const target = clamp(val, 1, pdfPages || 1)
                          requestBookPageAccess(target, () => {
                            animateReaderTurn(target >= pdfPage ? 'next' : 'prev', () => setPdfPage(target))
                          })
                        }
                        setPdfInputPage('')
                      }}
                      disabled={
                        !pdfPages
                      }
                    >
                      Go
                    </button>
                  </div>
                ) : (
                  <div className="reader-page-jump">
                    <label>
                      Page
                    </label>

                    <input
                      type="number"
                      min="1"
                      max={
                        epubPages || 1
                      }
                      value={
                        epubPageInputFocused ? epubInputPage : epubPage
                      }
                      inputMode="numeric"
                      className="reader-page-input"
                      onFocus={() => {
                        setEpubPageInputFocused(true)
                        setEpubInputPage(String(epubPage))
                      }}
                      onBlur={() => {
                        setEpubPageInputFocused(false)
                        setEpubInputPage('')
                      }}
                      onChange={(
                        event
                      ) => {
                        setEpubInputPage(event.target.value.replace(/\\D/g, ''))
                      }}
                      onKeyDown={(
                        event
                      ) => {
                        if (
                          event.key ===
                          'Enter'
                        ) {
                          const val = parseInt(epubInputPage, 10)
                          if (Number.isFinite(val)) {
                            jumpEpubByPage(val)
                          }
                          setEpubInputPage('')
                        }
                      }}
                    />

                    <span>
                      {' / '}
                      {epubPages ||
                        (epubLocationsReady
                          ? '—'
                          : 'Preparing…')}
                    </span>

                    <button
                      type="button"
                      className="reader-page-go"
                      onClick={() => {
                        const val = parseInt(epubInputPage, 10)
                        if (Number.isFinite(val)) {
                          jumpEpubByPage(val)
                        }
                        setEpubInputPage('')
                      }}
                      disabled={
                        !epubReady ||
                        !epubPages
                      }
                    >
                      Go
                    </button>
                  </div>
                )}

                <button
                  disabled={
                    readerType ===
                      'pdf'
                      ? !pdfPages ||
                      (pdfPage >= pdfPages &&
                        !(readerPreviewOnly && pdfPage >= BOOK_FREE_PAGES))
                      : !epubReady
                  }
                  onClick={
                    readerNext
                  }
                >
                  Next →
                </button>
              </div>

              <div className="reader-zoom">
                <button
                  onClick={
                    zoomOut
                  }
                >
                  −
                </button>

                <span>
                  {readerType ===
                    'pdf'
                    ? `${Math.round(
                      pdfScale *
                      100
                    )}%`
                    : `${epubFontScale}%`}
                </span>

                <button
                  onClick={
                    zoomIn
                  }
                >
                  +
                </button>

                <button
                  onClick={
                    zoomReset
                  }
                >
                  Reset
                </button>
              </div>

              {activePlayerKind === 'readaloud' && (
                <div className="reader-player-shell">
                  {ttsPlayerMinimized ? (
                    <div className="reader-mini-player">
                      <button
                        type="button"
                        className="reader-mini-play"
                        onClick={readAloud}
                        aria-label={isReading ? 'Stop Read Aloud' : 'Start Read Aloud'}
                      >
                        {isReading ? '❚❚' : '▶'}
                      </button>
                      <span className="reader-mini-copy">
                        <strong>Read Aloud</strong>
                        <small>{readAloudLabel || 'Player minimized'}</small>
                      </span>
                      <button
                        type="button"
                        onClick={restoreTtsPlayer}
                        disabled={readerLocked}
                        aria-label="Expand Read Aloud player"
                        title="Expand Read Aloud player"
                      >
                        ⤢
                      </button>
                      <button
                        type="button"
                        onClick={toggleReaderLock}
                        aria-pressed={readerLocked}
                        aria-label={readerLocked ? 'Unlock reading screen' : 'Lock reading screen'}
                        title={readerLocked ? 'Unlock reading screen' : 'Lock reading screen'}
                      >
                        {readerLocked ? '🔓' : '🔒'}
                      </button>
                    </div>
                  ) : (
                    <div className="reader-player">
                <div className="reader-player-nav">
                  <button
                    onClick={readerPrevious}
                    title="Previous page / chapter"
                    aria-label="Previous page or chapter"
                  >
                    ⏮
                  </button>

                  <button
                    className="reader-play-button"
                    onClick={readAloud}
                    aria-label={isReading ? 'Pause read aloud' : 'Start read aloud'}
                  >
                    {isReading ? '❚❚' : '▶'}
                  </button>

                  <button
                    onClick={readerNext}
                    title="Next page / chapter"
                    aria-label="Next page or chapter"
                  >
                    ⏭
                  </button>
                </div>

                <div className="reader-player-progress">
                  <div className="reader-progress">
                    <div
                      className="reader-progress-bar"
                      style={{
                        width: `${readAloudProgress}%`,
                      }}
                    />
                  </div>

                  <span className="reader-progress-label">
                    {Math.round(readAloudProgress)}%
                  </span>
                </div>

                <label className="reader-player-volume">
                  <span aria-hidden="true">🔊</span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={Number(accountSettings.ttsVolume ?? 1)}
                    onChange={(event) => handleAccountSettingsChange({ ...accountSettings, ttsVolume: Number(event.target.value) })}
                    aria-label="Read aloud volume"
                  />
                </label>

                <select
                  className="reader-player-speed"
                  value={Number(accountSettings.ttsSpeed ?? 1)}
                  onChange={(event) => handleAccountSettingsChange({ ...accountSettings, ttsSpeed: Number(event.target.value) })}
                  aria-label="Read aloud speed"
                >
                  <option value="0.5">0.5x</option>
                  <option value="0.75">0.75x</option>
                  <option value="1">1x</option>
                  <option value="1.25">1.25x</option>
                  <option value="1.5">1.5x</option>
                  <option value="2">2x</option>
                </select>

                <select
                  className="reader-player-sleep"
                  value={sleepMinutes}
                  onChange={(event) =>
                    startSleepTimer(Number(event.target.value))
                  }
                  aria-label="Sleep timer"
                >
                  <option value="0">😴 Sleep Off</option>
                  <option value="5">5 min</option>
                  <option value="10">10 min</option>
                  <option value="15">15 min</option>
                  <option value="30">30 min</option>
                  <option value="60">60 min</option>
                </select>
                    </div>
                  )}
                </div>
              )}

              {readAloudLabel && (
                <div className="reader-read-status">
                  {readAloudLabel}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================
         BOTTOM NAV
      ===================================================== */}

      <nav
        className={`bottom-nav ${isAdmin ? 'admin-bottom-nav' : ''}`}
        aria-label="Mobile navigation"
      >
        <button type="button" className={page === 'home' ? 'active' : ''} aria-current={page === 'home' ? 'page' : undefined} onClick={() => navigateTopLevel('home')}>
          <span>⌂</span><small>Home</small>
        </button>

        <button
          type="button"
          onClick={() => {
            setSelectedStory(null)
            setSelectedBook(null)
            setSelectedVideo(null)
            setBooksModalOpen(false)
            setVideoModalOpen(false)
            replaceAppHistory('audio-list')
            setPage('home')
            requestAnimationFrame(() => document.getElementById('stories')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
          }}
        >
          <span>🎧</span><small>Audio Stories</small>
        </button>

        <button type="button" aria-current={page === 'books' ? 'page' : undefined} className={page === 'books' ? 'active' : ''} onClick={() => navigateTopLevel('books')}>
          <span>📚</span><small>Books</small>
        </button>

        <button type="button" aria-current={page === 'videos' ? 'page' : undefined} className={page === 'videos' ? 'active' : ''} onClick={() => navigateTopLevel('videos')}>
          <span>🎬</span><small>Videos</small>
        </button>

        <button className={page === 'vip' ? 'active' : ''} onClick={() => navigateTopLevel('vip')}>
          <span>♛</span><small>VIP</small>
        </button>

        <button className={page === 'library' ? 'active' : ''} onClick={() => navigateTopLevel('library')}>
          <span>♡</span><small>Library</small>
        </button>

        <button className={page === 'account' ? 'active' : ''} onClick={() => {
          if (loggedIn) navigateTopLevel('account')
          else setLoginOpen(true)
        }}>
          <span>👤</span><small>{loggedIn ? 'Account' : 'Login'}</small>
        </button>

        {isAdmin && (
          <button type="button" className={adminOpen ? 'active' : ''} aria-current={adminOpen ? 'page' : undefined} onClick={() => setAdminOpen(true)}>
            <span>⚙</span><small>Admin</small>
          </button>
        )}
      </nav>
    </div>
  )
}

/* =========================================================
   TIME
========================================================= */

function formatTime(seconds) {
  if (
    !Number.isFinite(
      seconds
    )
  ) {
    return '00:00'
  }

  const min =
    Math.floor(
      seconds / 60
    )

  const sec =
    Math.floor(
      seconds % 60
    )

  return `${String(
    min
  ).padStart(
    2,
    '0'
  )}:${String(sec).padStart(
    2,
    '0'
  )}`
}

export default App
