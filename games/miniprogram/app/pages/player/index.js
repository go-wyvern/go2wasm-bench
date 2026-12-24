const catalog = require('../../data/games.js')

Page({
  data: { featured: {}, games: [], categories: ['全部', 'Arcade', 'Puzzles', 'Platformers', 'Action', 'Sports & racing', 'Sandbox'], selectedCategory: '全部', query: '' },
  onLoad() { this.allGames = catalog.games; this.setData({ featured: this.allGames.find(game => game.id === catalog.featured) || this.allGames[0], games: this.allGames }) },
  onSearch(event) { this.setData({ query: event.detail.value }); this.filter(event.detail.value, this.data.selectedCategory) },
  selectCategory(event) { const category = event.currentTarget.dataset.category; this.setData({ selectedCategory: category }); this.filter(this.data.query, category) },
  filter(query, category) { const needle = (query || '').trim().toLowerCase(); const games = this.allGames.filter(game => (category === '全部' || game.category === category) && (!needle || game.name.toLowerCase().includes(needle) || game.nameZh.includes(needle) || game.id.includes(needle))); this.setData({ games }) },
  playFeatured() { this.openGame({ currentTarget: { dataset: { id: catalog.featured } } }) },
  openGame(event) { wx.navigateTo({ url: `/pages/game/index?id=${event.currentTarget.dataset.id}` }) }
})
