import React, { useCallback, useEffect, useMemo, useState } from 'react';
import '../styles/ProductManagement.css';

const API_BASE_URL = process.env.REACT_APP_API_URL || 'http://localhost:3001';
const REFRESH_INTERVAL_MS = 30000;
const SESSION_ERROR_RE = /Google session expired|No refresh token is set|Not authenticated|Invalid token/i;

const emptyProduct = {
  id: '',
  name: '',
  quantity: 0,
  totalWeight: 0
};

function normalizeText(value) {
  return String(value || '').trim();
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatWeight(value) {
  return toNumber(value).toFixed(1);
}

function ProductManagement({ token, userName }) {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedProductId, setSelectedProductId] = useState(null);
  const [weightChange, setWeightChange] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [sortBy, setSortBy] = useState('name');
  const [newProduct, setNewProduct] = useState(emptyProduct);

  const redirectToLogin = useCallback(async () => {
    localStorage.removeItem('authToken');
    localStorage.removeItem('userName');

    try {
      const response = await fetch(`${API_BASE_URL}/auth/url`, {
        headers: { Accept: 'application/json' }
      });

      if (!response.ok) {
        throw new Error('Unable to start login');
      }

      const data = await response.json();
      if (data?.url) {
        window.location.href = data.url;
        return true;
      }
    } catch (loginError) {
      console.error('Login redirect failed:', loginError);
      setError('Не вдалося повторно відкрити вхід. Спробуйте ще раз.');
    }

    return false;
  }, []);

  const handleReconnectGoogle = useCallback(() => {
    redirectToLogin();
  }, [redirectToLogin]);

  const fetchProducts = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/api/products`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (!response.ok) {
        const detail = await response.text();
        const shouldRetryLogin = response.status === 401 || response.status === 403;

        if (shouldRetryLogin && SESSION_ERROR_RE.test(detail)) {
          setError('Сесію завершено. Відкриваю повторний вхід...');
          await redirectToLogin();
          return;
        }

        throw new Error(detail || 'Failed to fetch');
      }

      const data = await response.json();
      setProducts(Array.isArray(data) ? data : []);
      setError('');
    } catch (fetchError) {
      console.error('Error fetching products:', fetchError);
      setError(fetchError.message || 'Не вдалося завантажити товари');
    } finally {
      setLoading(false);
    }
  }, [token, redirectToLogin]);

  useEffect(() => {
    fetchProducts();

    const intervalId = window.setInterval(fetchProducts, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
  }, [fetchProducts]);

  const filteredProducts = useMemo(() => {
    const query = searchTerm.toLowerCase().trim();

    return [...products]
      .filter((product) => {
        if (!query) return true;
        return (
          normalizeText(product.name).toLowerCase().includes(query) ||
          normalizeText(product.id).toLowerCase().includes(query)
        );
      })
      .sort((a, b) => {
        switch (sortBy) {
          case 'weight':
            return toNumber(b.totalWeight) - toNumber(a.totalWeight);
          case 'quantity':
            return toNumber(b.quantity) - toNumber(a.quantity);
          default:
            return normalizeText(a.name).localeCompare(normalizeText(b.name), 'uk');
        }
      });
  }, [products, searchTerm, sortBy]);

  const selectedProduct = useMemo(
    () => products.find((product) => product.id === selectedProductId) || null,
    [products, selectedProductId]
  );

  const handleWeightUpdate = async () => {
    if (!selectedProduct) return;

    const change = Number(weightChange);
    if (!Number.isFinite(change) || change === 0) {
      alert('Введіть коректне число');
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/products/${encodeURIComponent(selectedProduct.id)}/update-weight`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          weightChange: change,
          quantity: selectedProduct.quantity
        })
      });

      if (!response.ok) {
        const detail = await response.text();
        const shouldRetryLogin = response.status === 401 || response.status === 403;

        if (shouldRetryLogin && SESSION_ERROR_RE.test(detail)) {
          await redirectToLogin();
          return;
        }

        throw new Error(detail || 'Failed to update');
      }

      setProducts((current) =>
        current.map((product) =>
          product.id === selectedProduct.id
            ? {
                ...product,
                totalWeight: toNumber(product.totalWeight) + change
              }
            : product
        )
      );
      setSelectedProductId(null);
      setWeightChange('');
      setError('');
    } catch (updateError) {
      console.error('Error updating weight:', updateError);
      alert(updateError.message || 'Помилка при оновленні');
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddProduct = async () => {
    const id = normalizeText(newProduct.id);
    const name = normalizeText(newProduct.name);

    if (!id || !name) {
      alert('Заповніть ID та назву товару');
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/products`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          id,
          name,
          quantity: toNumber(newProduct.quantity),
          totalWeight: toNumber(newProduct.totalWeight)
        })
      });

      if (!response.ok) {
        const detail = await response.text();
        const shouldRetryLogin = response.status === 401 || response.status === 403;

        if (shouldRetryLogin && SESSION_ERROR_RE.test(detail)) {
          await redirectToLogin();
          return;
        }

        throw new Error(detail || 'Failed to add product');
      }

      await fetchProducts();
      setShowAddForm(false);
      setNewProduct(emptyProduct);
      setError('');
    } catch (addError) {
      console.error('Error adding product:', addError);
      alert(addError.message || 'Помилка при додаванні товару');
    } finally {
      setIsSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="loading-card">
          <div className="spinner" />
          <div>
            <h2>Завантажуємо товари</h2>
            <p>Підтягуємо дані з таблиці та готуємо панель керування.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="product-management">
      <header className="header">
        <div className="header-left">
          <p className="eyebrow">Бар-інвентар</p>
          <h1>Управління товарами</h1>
          <p className="user-info">Користувач: {userName || 'Гість'}</p>
        </div>
        <button
          className="logout-btn"
          onClick={() => {
            localStorage.removeItem('authToken');
            localStorage.removeItem('userName');
            window.location.reload();
          }}
        >
          Вийти
        </button>
      </header>

      <section className="hero-panel">
        <div>
          <span className="hero-chip">Google Sheets sync</span>
          <h2>Швидкий облік, чистий інтерфейс і менше зайвих кліків.</h2>
          <p>
            Додавайте товари, змінюйте вагу та тримайте склад у порядку без окремих складних вікон.
          </p>
        </div>

        <div className="hero-stats">
          <div className="stat-card">
            <span>Товарів</span>
            <strong>{filteredProducts.length}</strong>
          </div>
          <div className="stat-card">
            <span>Вибрано</span>
            <strong>{selectedProduct ? '1' : '0'}</strong>
          </div>
        </div>
      </section>

      <section className="controls">
        <div className="search-container">
          <label htmlFor="product-search">Пошук</label>
          <input
            id="product-search"
            type="text"
            placeholder="Шукайте за назвою або ID"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            className="search-input"
          />
        </div>

        <div className="select-container">
          <label htmlFor="sort-by">Сортування</label>
          <select
            id="sort-by"
            value={sortBy}
            onChange={(event) => setSortBy(event.target.value)}
            className="sort-select"
          >
            <option value="name">За назвою</option>
            <option value="weight">За вагою</option>
            <option value="quantity">За кількістю</option>
          </select>
        </div>

        <div className="controls-actions">
          <button className="btn btn-primary" onClick={() => setShowAddForm(true)}>
            + Додати товар
          </button>
          <button className="btn btn-info" onClick={fetchProducts} disabled={isSaving}>
            Оновити
          </button>
          <button className="btn btn-secondary" onClick={handleReconnectGoogle}>
            Перепідключити Google
          </button>
        </div>
      </section>

      {showAddForm && (
        <section className="add-form-container">
          <div className="add-form">
            <div className="form-header">
              <h2>Новий товар</h2>
              <button className="close-btn" onClick={() => setShowAddForm(false)}>
                Закрити
              </button>
            </div>

            <div className="form-grid">
              <div className="form-group">
                <label htmlFor="product-id">ID товару</label>
                <input
                  id="product-id"
                  type="text"
                  value={newProduct.id}
                  onChange={(event) => setNewProduct({ ...newProduct, id: event.target.value })}
                  placeholder="TOV001"
                />
              </div>

              <div className="form-group">
                <label htmlFor="product-name">Назва товару</label>
                <input
                  id="product-name"
                  type="text"
                  value={newProduct.name}
                  onChange={(event) => setNewProduct({ ...newProduct, name: event.target.value })}
                  placeholder="Наприклад: Вода 0.5 л"
                />
              </div>

              <div className="form-group">
                <label htmlFor="product-quantity">Кількість</label>
                <input
                  id="product-quantity"
                  type="number"
                  min="0"
                  step="1"
                  value={newProduct.quantity}
                  onChange={(event) => setNewProduct({ ...newProduct, quantity: event.target.value })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="product-weight">Загальна вага, г</label>
                <input
                  id="product-weight"
                  type="number"
                  min="0"
                  step="0.1"
                  value={newProduct.totalWeight}
                  onChange={(event) => setNewProduct({ ...newProduct, totalWeight: event.target.value })}
                />
              </div>
            </div>

            <div className="form-actions">
              <button className="btn btn-success" onClick={handleAddProduct} disabled={isSaving}>
                {isSaving ? 'Зберігаємо...' : 'Додати'}
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setShowAddForm(false);
                  setNewProduct(emptyProduct);
                }}
                disabled={isSaving}
              >
                Скасувати
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="products-section">
        <div className="section-header">
          <h3>Список товарів</h3>
          <p>
            Усього: <strong>{filteredProducts.length}</strong>
          </p>
        </div>

        {error && <div className="notice notice-error">{error}</div>}
        {error && SESSION_ERROR_RE.test(error) && (
          <div className="notice notice-error notice-inline">
            <div className="notice-copy">
              <strong>Потрібне повторне підключення Google.</strong>
              <p>Сесія завершилась або не має оновлення. Натисніть кнопку нижче, щоб увійти знову.</p>
            </div>
            <button className="btn btn-primary" onClick={handleReconnectGoogle}>
              Перепідключити Google
            </button>
          </div>
        )}

        {filteredProducts.length === 0 ? (
          <div className="empty-state">
            {searchTerm ? 'Товари не знайдені' : 'Поки немає жодного товару'}
          </div>
        ) : (
          <div className="products-grid">
            {filteredProducts.map((product) => {
              const isSelected = selectedProductId === product.id;

              return (
                <article
                  key={product.id}
                  className={`product-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedProductId(product.id)}
                >
                  <div className="product-header">
                    <div>
                      <p className="product-id">ID: {product.id}</p>
                      <h3 className="product-name">{product.name}</h3>
                    </div>
                    <span className="product-badge">Активний</span>
                  </div>

                  <div className="product-stats">
                    <div className="stat">
                      <span className="stat-label">Кількість</span>
                      <strong className="stat-value">{toNumber(product.quantity)}</strong>
                    </div>
                    <div className="stat">
                      <span className="stat-label">Вага</span>
                      <strong className="stat-value">{formatWeight(product.totalWeight)} г</strong>
                    </div>
                  </div>

                  {product.lastUpdated && (
                    <p className="last-updated">Оновлено: {product.lastUpdated}</p>
                  )}

                  {isSelected && (
                    <div className="weight-control" onClick={(event) => event.stopPropagation()}>
                      <label htmlFor={`weight-change-${product.id}`}>Змінити вагу, г</label>
                      <div className="input-group">
                        <input
                          id={`weight-change-${product.id}`}
                          type="number"
                          value={weightChange}
                          onChange={(event) => setWeightChange(event.target.value)}
                          placeholder="+50 або -20"
                          step="0.1"
                        />
                        <span className="hint">Плюс додає, мінус списує</span>
                      </div>
                      <div className="control-actions">
                        <button
                          className="btn btn-success"
                          onClick={handleWeightUpdate}
                          disabled={isSaving}
                        >
                          {isSaving ? 'Оновлюємо...' : 'Оновити вагу'}
                        </button>
                        <button
                          className="btn btn-secondary"
                          onClick={() => {
                            setSelectedProductId(null);
                            setWeightChange('');
                          }}
                          disabled={isSaving}
                        >
                          Закрити
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="info-panel">
        <h3>Підказки</h3>
        <ul>
          <li>Пошук працює за назвою та ID.</li>
          <li>Клік по картці відкриває зміну ваги.</li>
          <li>Дані автоматично оновлюються кожні 30 секунд.</li>
          <li>Видалення товарів прибрано з інтерфейсу та серверної логіки.</li>
        </ul>
      </section>
    </div>
  );
}

export default ProductManagement;
