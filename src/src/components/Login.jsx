import React, { useEffect, useState } from 'react';
import '../styles/Login.css';

const API_BASE_URL = process.env.REACT_APP_API_URL || '';

function Login({ onLoginSuccess, authError }) {
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('authToken');
    if (token) {
      onLoginSuccess(token);
    }
  }, [onLoginSuccess]);

  const handleLogin = async () => {
    setIsLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/auth/url`, {
        headers: { Accept: 'application/json' }
      });

      if (!response.ok) {
        throw new Error(`Authentication failed: ${response.status}`);
      }

      const data = await response.json();
      if (data?.url) {
        window.location.href = data.url;
        return;
      }

      throw new Error('No auth URL returned');
    } catch (loginError) {
      console.error('Login error:', loginError);
      alert('Помилка входу. Перевірте, чи сервер працює на порту 3001 і чи є доступ до Google-авторизації.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-container">
        <div className="login-copy">
          <span className="login-chip">Бар-інвентар</span>
          <h1>Увійдіть, щоб керувати товарами</h1>
          <p>
            Авторизація через Google відкриє доступ до Google Sheets, де зберігається склад.
          </p>
        </div>

        <div className="login-box">
          <div className="login-visual">
            <div className="login-orb orb-one" />
            <div className="login-orb orb-two" />
            <div className="login-orb orb-three" />
          </div>

          {authError && <div className="login-error" role="alert">{authError}</div>}

          <button className="login-action" onClick={handleLogin} disabled={isLoading}>
            {isLoading ? 'Відкриваємо вхід...' : 'Увійти через Google'}
          </button>

          <div className="login-info">
            <h3>Що далі</h3>
            <ul>
              <li>Після входу ви побачите список товарів.</li>
              <li>Можна додавати товари та оновлювати залишки.</li>
              <li>Видалення товарів вимкнено.</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

export default Login;
