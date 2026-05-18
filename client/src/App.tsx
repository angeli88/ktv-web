import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Display } from './pages/Display';
import { Mobile } from './pages/Mobile';

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Display />} />
        <Route path="/mobile" element={<Mobile />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
