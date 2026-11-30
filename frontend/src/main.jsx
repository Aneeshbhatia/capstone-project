import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import App from './App.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<App />} />
        <Route path="/queue" element={<App />} />
        <Route path="/recommendations" element={<App />} />
        <Route path="/appointments" element={<App />} />
        <Route path="/analytics" element={<App />} />
        <Route path="/services" element={<App />} />
        <Route path="/admin/tokens" element={<App />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </React.StrictMode>,
);
