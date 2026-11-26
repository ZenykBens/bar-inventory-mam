import React, { useState, useEffect } from 'react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import Login from './components/Login';
import ProductManagement from './components/ProductManagement';
import './styles/App.css';

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [token, setToken] = useState(null);
  const [userName, setUserName] = useState('');
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tokenFromUrl = params.get('token');
    const nameFromUrl = params.get('name');
    const authDenied = params.get('auth') === 'denied';

    if (authDenied) {
      localStorage.removeItem('authToken');
      localStorage.removeItem('userName');
      const attemptedEmail = params.get('email');
      setAuthError(
        attemptedEmail
          ? `Доступ не надано для ${attemptedEmail}. Переконайтеся, що ця сама адреса є в колонці A аркуша «Доступ» саме тієї таблиці, яку використовує додаток.`
          : 'Доступ не надано. Перевірте адресу Google-акаунта та список у колонці A аркуша «Доступ». '
      );
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    if (tokenFromUrl) {
      localStorage.setItem('authToken', tokenFromUrl);
      localStorage.setItem('userName', nameFromUrl || 'User');
      setToken(tokenFromUrl);
      setUserName(nameFromUrl || 'User');
      setIsAuthenticated(true);
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    const savedToken = localStorage.getItem('authToken');
    const savedName = localStorage.getItem('userName');
    if (savedToken) {
      setToken(savedToken);
      setUserName(savedName || 'User');
      setIsAuthenticated(true);
    }
  }, []);

  const handleLoginSuccess = (token) => {
    setToken(token);
    setIsAuthenticated(true);
    const name = localStorage.getItem('userName') || 'User';
    setUserName(name);
  };

  return (
    <GoogleOAuthProvider clientId={process.env.REACT_APP_GOOGLE_CLIENT_ID}>
      <div className="App">
        {isAuthenticated && token ? (
          <ProductManagement token={token} userName={userName} />
        ) : (
          <Login onLoginSuccess={handleLoginSuccess} authError={authError} />
        )}
      </div>
    </GoogleOAuthProvider>
  );
}

export default App;
