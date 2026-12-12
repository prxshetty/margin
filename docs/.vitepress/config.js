export default {
    appearance: false,
    title: 'margin',
    description: 'Notes in the margin of your manuscript',
    base: '/margin/docs/',
    themeConfig: {
        logo: '/logo-white.png',
        siteTitle: false,
        socialLinks: [
            { icon: 'github', link: 'https://github.com/prxshetty/margin' }
        ],
        sidebar: [
            {
                items: [
                    { text: 'Overview', link: '/' },
                    { text: 'Getting Started', link: '/getting-started' },
                    { text: 'AI Assist', link: '/ai-assist' },
                    {
                        text: 'Configuration',
                        collapsed: true,
                        items: [
                            { text: 'Workspaces', link: '/configuration/workspaces' },
                            { text: 'Images', link: '/configuration/images' },
                            { text: 'General', link: '/configuration/general' },
                            { text: 'Appearance', link: '/configuration/appearance' },
                            { text: 'Editor', link: '/configuration/editor' },
                            { text: 'Context', link: '/configuration/context' },
                            { text: 'Endpoints', link: '/configuration/endpoints' },
                            { text: 'Harnesses', link: '/configuration/harnesses' },
                            { text: 'Prompts', link: '/configuration/prompts' }
                        ]
                    },
                    { text: 'Writing Guide', link: '/writing-guide' },
                    { text: 'Debugging', link: '/debugging' }
                ]
            }
        ]
    }
}
