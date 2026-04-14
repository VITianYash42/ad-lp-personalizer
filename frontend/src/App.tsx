import { useEffect, useMemo, useState } from 'react';
import { checkBackendHealth, generatePersonalizedPage } from './api';
import type { GenerateResult } from './types';

type InputMode = 'upload' | 'url';
type TabMode = 'preview' | 'changes';

const STEP_ITEMS = [
  'Analyzing ad creative...',
  'Scraping landing page...',
  'Generating personalized version...',
] as const;

const MAX_FILE_SIZE_MB = 8;

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function App() {
  const baseTitle = 'Ad LP Personalizer';
  const [inputMode, setInputMode] = useState<InputMode>('upload');
  const [adFile, setAdFile] = useState<File | null>(null);
  const [adUrl, setAdUrl] = useState('');
  const [landingPageUrl, setLandingPageUrl] = useState('');
  const [previewThumbUrl, setPreviewThumbUrl] = useState<string | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [activeTab, setActiveTab] = useState<TabMode>('preview');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const [backendStatus, setBackendStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [dragActive, setDragActive] = useState(false);
  const [adDescription, setAdDescription] = useState('');
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  const steps = useMemo(() => [...STEP_ITEMS], []);

  const readinessLabel = useMemo(() => {
    if (loading) {
      return 'Processing...';
    }
    if (result) {
      return 'Result Ready';
    }
    return 'Awaiting Input';
  }, [loading, result]);

  useEffect(() => {
    let statusPrefix = '○';
    if (backendStatus === 'online') {
      statusPrefix = '●';
    }
    if (backendStatus === 'offline') {
      statusPrefix = '◌';
    }
    document.title = `${statusPrefix} ${baseTitle}`;

    return () => {
      document.title = baseTitle;
    };
  }, [backendStatus]);

  useEffect(() => {
    let mounted = true;

    const runHealthCheck = async () => {
      try {
        await checkBackendHealth();
        if (mounted) {
          setBackendStatus('online');
        }
      } catch (_error) {
        if (mounted) {
          setBackendStatus('offline');
        }
      }
    };

    runHealthCheck();
    const intervalId = window.setInterval(runHealthCheck, 15000);

    return () => {
      mounted = false;
      window.clearInterval(intervalId);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewThumbUrl) {
        URL.revokeObjectURL(previewThumbUrl);
      }
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [previewThumbUrl, blobUrl]);

  useEffect(() => {
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      setBlobUrl(null);
    }

    if (result?.personalized_html) {
      const newBlobUrl = URL.createObjectURL(
        new Blob([result.personalized_html], { type: 'text/html' }),
      );
      setBlobUrl(newBlobUrl);
    }
  }, [result]);

  function onFileSelect(file: File | null) {
    if (previewThumbUrl) {
      URL.revokeObjectURL(previewThumbUrl);
      setPreviewThumbUrl(null);
    }

    if (file && file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
      setError(`Please upload an image smaller than ${MAX_FILE_SIZE_MB}MB.`);
      setAdFile(null);
      return;
    }

    setAdFile(file);
    if (file) {
      setError(null);
      setPreviewThumbUrl(URL.createObjectURL(file));
    }
  }

  function handleDrop(event: React.DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragActive(false);
    const droppedFile = event.dataTransfer.files?.[0] || null;
    onFileSelect(droppedFile);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResult(null);
    setCompletedSteps([]);
    setShowProgress(true);

    if (inputMode === 'upload' && !adFile) {
      setError('Please upload an ad image.');
      return;
    }

    if (inputMode === 'url' && !adUrl.trim()) {
      setError('Please provide an ad image URL.');
      return;
    }

    if (!landingPageUrl.trim()) {
      setError('Please provide a landing page URL.');
      return;
    }

    const formData = new FormData();
    if (inputMode === 'upload' && adFile) {
      formData.append('ad_image', adFile);
    }
    if (inputMode === 'url' && adUrl.trim()) {
      formData.append('ad_url', adUrl.trim());
    }
    formData.append('landing_page_url', landingPageUrl.trim());
    formData.append('ad_description', adDescription.trim());
    setLoading(true);
    try {
      const data = (await generatePersonalizedPage(formData)) as GenerateResult;

      for (let i = 0; i < steps.length; i += 1) {
        await wait(2000);
        setCompletedSteps((prev) => [...prev, i]);
      }

      setResult(data);
      setActiveTab('preview');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong';
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  function handleDownload() {
    if (!result?.personalized_html) {
      return;
    }

    const url = URL.createObjectURL(new Blob([result.personalized_html], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'personalized-page.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="app-shell">
      <div className="mesh-bg" aria-hidden="true" />

      <header className="top-bar">
        <div>
          <p className="eyebrow">Conversion Workflow</p>
          <h1>Ad LP Personalizer</h1>
        </div>
        <div className="status-stack">
          <span className={backendStatus === 'online' ? 'status-chip online' : 'status-chip offline'}>
            Backend:{' '}
            {backendStatus === 'checking'
              ? 'Checking...'
              : backendStatus === 'online'
                ? 'Online'
                : 'Offline'}
          </span>
          <span className={loading ? 'status-chip running' : 'status-chip'}>{readinessLabel}</span>
        </div>
      </header>

      <div className="layout">
        <section className="left-panel card">
          <div className="toggle-row">
            <button
              type="button"
              className={inputMode === 'upload' ? 'toggle active' : 'toggle'}
              onClick={() => setInputMode('upload')}
            >
              Upload Image
            </button>
            <button
              type="button"
              className={inputMode === 'url' ? 'toggle active' : 'toggle'}
              onClick={() => setInputMode('url')}
            >
              Paste URL
            </button>
          </div>

          <form onSubmit={handleSubmit}>
            {inputMode === 'upload' ? (
              <label
                className={dragActive ? 'drop-zone active' : 'drop-zone'}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleDrop}
              >
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => onFileSelect(e.target.files?.[0] || null)}
                />
                <span className="drop-title">Drop your ad creative here</span>
                <span className="drop-sub">PNG, JPG, WEBP up to {MAX_FILE_SIZE_MB}MB</span>
                <span className="drop-file">{adFile ? adFile.name : 'or click to browse'}</span>
              </label>
            ) : (
              <input
                className="text-input"
                type="url"
                placeholder="https://your-ad-image.com/ad.jpg"
                value={adUrl}
                onChange={(e) => setAdUrl(e.target.value)}
              />
            )}

            {previewThumbUrl && (
              <div className="thumb-wrap">
                <img src={previewThumbUrl} alt="Ad thumbnail preview" className="thumb" />
              </div>
            )}

            <div className="field-block">
            <label className="field-label">Describe your ad creative</label>
            <textarea
                className="text-input"
                placeholder="e.g. World's Best Leather Purse — premium handbag, bold confident tone, CTA is Shop Now, no discount"
                rows={3}
                value={adDescription}
                onChange={(e) => setAdDescription(e.target.value)}
                style={{ resize: 'vertical', fontFamily: 'inherit' }}
            />
            </div>
            <div className="field-block">
              <label className="field-label">Landing Page URL</label>
              <input
                className="text-input"
                type="url"
                placeholder="https://your-landing-page.com"
                value={landingPageUrl}
                onChange={(e) => setLandingPageUrl(e.target.value)}
              />
            </div>

            <button type="submit" className="primary-btn" disabled={loading}>
              {loading ? 'Generating...' : 'Personalize Page'}
            </button>
          </form>

          {showProgress && (
            <div className="progress-wrap">
              {steps.map((step, index) => {
                const done = completedSteps.includes(index);
                const active = loading && !done && completedSteps.length === index;
                return (
                  <div className={done ? 'progress-step done' : active ? 'progress-step active' : 'progress-step'} key={step}>
                    <span className="checkmark">{done ? '✓' : active ? '●' : '○'}</span>
                    <span>{step}</span>
                  </div>
                );
              })}
            </div>
          )}

          {error && <p className="error-msg">{error}</p>}
        </section>

        <section className="right-panel card">
          {!result ? (
            <div className="empty-state">
              <h2>Ready To Generate</h2>
              <p>
                Upload an ad creative and landing page URL. The personalized output and change log will appear
                here with a live preview.
              </p>
              <div className="empty-grid">
                <div>
                  <h3>Output Includes</h3>
                  <ul>
                    <li>Ad message extraction</li>
                    <li>CRO alignment tags</li>
                    <li>Zone-by-zone copy changes</li>
                  </ul>
                </div>
                <div>
                  <h3>Preview Mode</h3>
                  <ul>
                    <li>Full rendered HTML in iframe</li>
                    <li>Asset links normalized</li>
                    <li>Downloadable final page</li>
                  </ul>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="analysis-card">
                <div className="analysis-head">
                  <h2>Ad Analysis</h2>
                  <span className="pill gray">{result.ad_analysis.offer_type}</span>
                </div>
                <p>
                  <strong>Headline:</strong> {result.ad_analysis.headline}
                </p>
                <p>
                  <strong>CTA:</strong> {result.ad_analysis.cta_text}
                </p>
                <div className="pill-row">
                  {result.ad_analysis.tone_keywords.map((kw) => (
                    <span className="pill gray" key={kw}>
                      {kw}
                    </span>
                  ))}
                </div>
              </div>

              <div className="pill-row tags-row">
                {result.cro_tags.map((tag) => (
                  <span className="pill green" key={tag}>
                    {tag}
                  </span>
                ))}
              </div>

              <div className="tabs">
                <button
                  type="button"
                  className={activeTab === 'preview' ? 'tab active' : 'tab'}
                  onClick={() => setActiveTab('preview')}
                >
                  Preview
                </button>
                <button
                  type="button"
                  className={activeTab === 'changes' ? 'tab active' : 'tab'}
                  onClick={() => setActiveTab('changes')}
                >
                  Changes
                </button>
              </div>

              {activeTab === 'preview' ? (
                <div className="iframe-wrap">
                  {blobUrl && (
                    <iframe
                      title="Personalized landing page preview"
                      src={blobUrl}
                      sandbox="allow-same-origin allow-forms allow-scripts"
                      referrerPolicy="no-referrer"
                    />
                  )}
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Zone</th>
                        <th>Original</th>
                        <th>Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.diff_summary.map((item, index) => (
                        <tr key={`${item.zone}-${index}`}>
                          <td>{item.zone}</td>
                          <td>{item.original}</td>
                          <td>{item.updated}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <button type="button" className="primary-btn" onClick={handleDownload}>
                Download Personalized HTML
              </button>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export default App;
