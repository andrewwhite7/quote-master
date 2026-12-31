import { describe, expect, it } from 'vitest'
import {
  PHOTO_UNKNOWN_MAX_ATTEMPTS,
  photoErrorStatus,
  photoFailureKind,
  shouldGiveUpPhoto,
} from '../../app/utils/photoUpload'

describe('job photo upload failure kinds', () => {
  it('reads a Supabase Storage 400 from statusCode', () => {
    expect(photoErrorStatus({ statusCode: '400', message: 'mime type application/octet-stream is not supported' })).toBe(400)
    expect(photoFailureKind({ statusCode: '400', message: 'mime type application/octet-stream is not supported' })).toBe('permanent')
  })

  it('treats 413 and unsupported types as permanent', () => {
    expect(photoFailureKind({ status: 413, message: 'Payload too large' })).toBe('permanent')
    expect(photoFailureKind({ statusCode: '415', message: 'unsupported' })).toBe('permanent')
    expect(photoFailureKind(Object.assign(new Error('That file is an unsupported photo.'), { status: 415 }))).toBe('permanent')
  })

  it('keeps auth failures queued', () => {
    expect(photoFailureKind({ status: 401, message: 'JWT expired' })).toBe('auth')
    expect(photoFailureKind({ statusCode: '403', message: 'Unauthorized' })).toBe('auth')
    expect(shouldGiveUpPhoto('auth', 20)).toBe(false)
  })

  it('treats a Storage 400 with a JWT body as auth, not a permanent refusal', () => {
    expect(photoFailureKind({ status: 400, statusCode: '403', message: 'jwt expired' })).toBe('auth')
    expect(photoFailureKind({ status: 400, message: 'mime type not supported' })).toBe('permanent')
  })

  it('keeps a 400 queued as auth when only the body statusCode is 403', () => {
    expect(photoFailureKind({ status: 400, statusCode: '403', message: 'Bad Request' })).toBe('auth')
    expect(shouldGiveUpPhoto('auth', 1)).toBe(false)
  })

  it('keeps a 400 queued as auth when only the body statusCode is 401', () => {
    expect(photoFailureKind({ status: 400, statusCode: '401', message: 'Bad Request' })).toBe('auth')
    expect(shouldGiveUpPhoto('auth', 1)).toBe(false)
  })

  it('keeps a 400 queued as auth when only the message is a JWT failure', () => {
    expect(photoFailureKind({ status: 400, message: 'jwt expired' })).toBe('auth')
    expect(photoFailureKind({ status: 400, message: 'Invalid JWT' })).toBe('auth')
    expect(shouldGiveUpPhoto('auth', 1)).toBe(false)
  })

  it('keeps offline and network failures queued', () => {
    expect(photoFailureKind(new Error('Failed to fetch'))).toBe('transient')
    expect(photoFailureKind({ status: 503, message: 'unavailable' })).toBe('transient')
    expect(photoFailureKind({ status: 429, message: 'slow down' })).toBe('transient')
    expect(shouldGiveUpPhoto('transient', 20)).toBe(false)
  })

  it('parks a clearly permanent error on the first attempt', () => {
    expect(shouldGiveUpPhoto('permanent', 1)).toBe(true)
  })

  it('parks an unknown error only after a bounded number of attempts', () => {
    expect(photoFailureKind(new Error('something odd'))).toBe('unknown')
    expect(shouldGiveUpPhoto('unknown', PHOTO_UNKNOWN_MAX_ATTEMPTS - 1)).toBe(false)
    expect(shouldGiveUpPhoto('unknown', PHOTO_UNKNOWN_MAX_ATTEMPTS)).toBe(true)
  })
})
