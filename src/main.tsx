import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './app/App';
import './styles/base.css';
import './styles/panels.css';
import './styles/ai.css';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
