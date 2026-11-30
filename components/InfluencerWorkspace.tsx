import React, { useState, useEffect } from 'react';
import InfluencerPerformance from './InfluencerPerformance';
import InfluencerProgress from './InfluencerProgress';
import { PRODUCTS, DEFAULT_PRODUCT } from '../types';

type SubTab = 'dashboard' | 'progress';

const PRODUCT_STORAGE_KEY = 'tp_influencer_product';

const parseSubTabFromUrl = (): SubTab => {
    try {
        const path = window.location.pathname;
        const parts = path.split('/').filter(Boolean);
        if (parts[0] === 'influencer') {
            const sub = parts[1] as SubTab;
            if (['dashboard', 'progress'].includes(sub)) {
                return sub;
            }
        }
    } catch {
        /* A window without history or location: the default view stands. */
    }
    return 'dashboard';
};

/* The product the whole workspace is about. It lives here, above both views,
   for two reasons: the switch appears in each of them and they must agree,
   and moving between Dashboard and Progress should not quietly change which
   product you are reading. It survives a reload too — which product someone
   works on is a standing fact about their week, not a per-visit choice. */
const readStoredProduct = (): string => {
    try {
        const saved = localStorage.getItem(PRODUCT_STORAGE_KEY);
        if (saved && (PRODUCTS as readonly string[]).includes(saved)) return saved;
    } catch {
        /* Storage can be blocked; the default product stands. */
    }
    return DEFAULT_PRODUCT;
};

const InfluencerWorkspace: React.FC = () => {
    const [activeTab, setActiveTabState] = useState<SubTab>(parseSubTabFromUrl);
    const [product, setProductState] = useState<string>(readStoredProduct);

    const handleProductChange = (next: string) => {
        setProductState(next);
        try {
            localStorage.setItem(PRODUCT_STORAGE_KEY, next);
        } catch {
            /* Storage can be blocked; the switch still works for this visit. */
        }
    };

    const updateUrlSubtab = (subtab: SubTab) => {
        try {
            window.history.pushState({}, '', `/influencer/${subtab}`);
        } catch {
            /* No history API: the view still changes, the URL does not. */
        }
    };

    const handleSelectTab = (tabId: SubTab) => {
        setActiveTabState(tabId);
        updateUrlSubtab(tabId);
    };

    useEffect(() => {
        const handlePopState = () => {
            setActiveTabState(parseSubTabFromUrl());
        };
        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, []);

    const tabs: { id: SubTab; label: string }[] = [
        { id: 'dashboard', label: 'Dashboard' },
        { id: 'progress', label: 'Progress' },
    ];

    const renderContent = () => {
        switch (activeTab) {
            case 'progress':
                return <InfluencerProgress product={product} onProductChange={handleProductChange} />;
            case 'dashboard':
            default:
                return <InfluencerPerformance product={product} onProductChange={handleProductChange} />;
        }
    };

    return (
        <div className="workspace-page influencer-workspace">
            <div className="workspace-tabs mb-6" role="tablist" aria-label="Influencer views">
                {tabs.map((tab) => (
                    <button
                        key={tab.id}
                        onClick={() => handleSelectTab(tab.id)}
                        className={`workspace-tab ${
                            activeTab === tab.id
                                ? 'is-active'
                                : ''
                        }`}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            <div className="workspace-view">
                {renderContent()}
            </div>
        </div>
    );
};

export default InfluencerWorkspace;
