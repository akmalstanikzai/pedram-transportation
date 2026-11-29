import { useState } from 'react'
import { processNextDocument, documentBuckets } from '../lib/documentStorage'

export default function DocumentMigration({ language }) {
  const t = (en, fa) => language === 'fa' ? fa : en
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(null)
  const [failures, setFailures] = useState([])
  const [error, setError] = useState('')
  async function migrate(action) {
    setRunning(true)
    setFailures([])
    setError('')
    let copied = 0
    try {
      for (const bucket of documentBuckets) {
        let cursor = null
        for (;;) {
          setProgress({ bucket, copied })
          const result = await processNextDocument(action, bucket, cursor)
          if (result.done) break
          cursor = result.next
          if (result.copied) copied++
          else setFailures(current => [...current, { bucket, path: cursor, error: result.error }])
        }
      }
      setProgress({ copied })
    } catch (failure) {
      setError(failure.message)
    } finally {
      setRunning(false)
    }
  }
  return <section className="documents-panel">
    <h2>{t('Copy existing documents to Cloudflare', 'کاپی اسناد موجود به کلادفلر')}</h2>
    <p>{t('Keep this page open until the copy finishes. You can restart it safely.', 'تا ختم کاپی این صفحه را باز بگذارید. می‌توانید دوباره آغاز کنید.')}</p>
    <button type="button" className="registry-primary" disabled={running} onClick={() => migrate('copy')}>
      {running ? t('Copying…', 'در حال کاپی…') : t('Copy documents', 'کاپی اسناد')}
    </button>
    <button type="button" className="registry-primary" disabled={running} onClick={() => migrate('audit')}>
      {t('Check files in Cloudflare', 'بررسی فایل‌ها در کلادفلر')}
    </button>
    {progress && <p role="status">{t('Verified copies', 'کاپی‌های بررسی‌شده')}: {progress.copied} {progress.bucket}</p>}
    {error && <p role="alert">{error}</p>}
    {failures.length > 0 && <details>
      <summary>{t('Files that still need attention', 'فایل‌های نیازمند بررسی')} ({failures.length})</summary>
      <ul>{failures.map(file => <li key={file.bucket + '/' + file.path}>{file.bucket}/{file.path} · {file.error}</li>)}</ul>
    </details>}
  </section>
}
