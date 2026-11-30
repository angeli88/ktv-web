import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Display } from './pages/Display';
import { Library } from './pages/Library';
import { Mobile } from './pages/Mobile';
import { MobileLyrics } from './pages/MobileLyrics';
import { Settings } from './pages/Settings';
import { Studio } from './pages/Studio';

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Display />} />
        <Route path="/mobile" element={<Mobile />} />
        <Route path="/mobile/lyrics" element={<MobileLyrics />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/studio" element={<Studio />} />
        <Route path="/library" element={<Library />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
