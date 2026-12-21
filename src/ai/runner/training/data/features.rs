//! The in-memory replay store and its rebuildable backing
//! files hold exactly the same GameRecord. A batch pins the games it uses.
use super::{
    super::{
        files::Blob,
        runner::{game_record::GameRecord, record::Record, replay},
        settings::{Settings, Training},
        Result,
    },
    Locator,
};
use crate::ai::ModelSpec;
use hashlink::LruCache;
use std::{path::Path, rc::Rc};

struct Entry {
    bytes: usize,
    game: Rc<GameRecord>,
}

pub struct Records<'a> {
    pub(super) data: &'a Path,
    pub model: &'a ModelSpec,
    pub(super) training: &'a Training,
    pub(super) utility: &'a crate::ai::utility::Options,
    capacity: usize,
    used: usize,
    entries: LruCache<usize, Entry>,
}

impl<'a> Records<'a> {
    pub fn new(data: &'a Path, model: &'a ModelSpec, cfg: &'a Settings) -> Self {
        Self {
            data,
            model,
            training: &cfg.training,
            utility: &cfg.utility,
            capacity: cfg.training.cache_mib << 20,
            used: 0,
            // Evict by resident bytes. Record sizes vary with the game.
            entries: LruCache::new_unbounded(),
        }
    }

    pub fn raw(&self, id: usize) -> Result<Vec<u8>> {
        Blob::Game.read(self.data, id)
    }

    fn persist(&self, id: usize, game: &GameRecord) -> Result<usize> {
        let bytes = rmp_serde::to_vec_named(game)?;
        Blob::Features.put(self.data, id, &bytes)?;
        Ok(bytes.len())
    }

    pub(super) fn store(&mut self, id: usize, game: GameRecord) -> Result<usize> {
        if game.decisions.is_empty() {
            return Ok(0);
        }
        let size = self.persist(id, &game)?;
        self.keep(id, game);
        Ok(size)
    }

    pub fn get(&mut self, loc: &Locator) -> Result<Rc<GameRecord>> {
        let id = loc.id;
        if let Some(entry) = self.entries.get(&id) {
            return Ok(Rc::clone(&entry.game));
        }
        let game = if Blob::Features.path(self.data, id).try_exists()? {
            rmp_serde::from_slice(&Blob::Features.read(self.data, id)?)?
        } else {
            let raw: Record = serde_json::from_slice(&self.raw(id)?)?;
            let decoded = replay::decode(
                &raw,
                self.model,
                None,
                self.training.policy_target,
                |_, _| {},
            )?;
            self.persist(id, &decoded.game)?;
            decoded.game
        };
        Ok(self.keep(id, game))
    }

    fn keep(&mut self, key: usize, game: GameRecord) -> Rc<GameRecord> {
        let bytes = game.bytes();
        let game = Rc::new(game);
        if bytes <= self.capacity && !self.entries.contains_key(&key) {
            while self.capacity - self.used < bytes {
                let (_, oldest) = self.entries.remove_lru().unwrap();
                self.used -= oldest.bytes;
            }
            self.used += bytes;
            self.entries.insert(
                key,
                Entry {
                    bytes,
                    game: Rc::clone(&game),
                },
            );
        }
        game
    }
}
