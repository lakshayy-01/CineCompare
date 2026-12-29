/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DATA_ADAPTER_MODE?: 'demo' | 'mock-harness' | 'http-proxy';
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_MOCK_LATENCY_MS?: string;
  readonly VITE_MOCK_ERROR_RATE?: string;
  readonly VITE_ENABLE_METADATA_PREVIEW?: string;
  readonly VITE_ENABLE_METADATA_REVIEW?: string;
  readonly VITE_ENABLE_PARTNER_DASHBOARD?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
