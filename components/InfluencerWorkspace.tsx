import React, { useState, useEffect } from 'react';
import InfluencerPerformance from './InfluencerPerformance';
import InfluencerProgress from './InfluencerProgress';

type SubTab = 'dashboard' | 'progress';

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
    } catch (e) {}
    return 'dashboard';
};

const InfluencerWorkspace: React.FC = () => {
    const [activeTab, setActiveTabState] = useState<SubTab>(parseSubTabFromUrl);

    const updateUrlSubtab = (subtab: SubTab) => {
        try {
            window.history.pushState({}, '', `/influencer/${subtab}`);
        } catch (e) {}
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
            case 'dashboard':
                return <InfluencerPerformance />;
            case 'progress':
                return <InfluencerProgress />;
            default:
                return <InfluencerPerformance />;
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
