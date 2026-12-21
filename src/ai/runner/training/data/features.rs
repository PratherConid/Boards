//! The in-memory replay store and its rebuildable, content-addressed backing
//! files hold exactly the same GameRecord. A batch pins the games it uses.
use super::{
    super::{
        files::{self, Blob},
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
    entries: LruCache<String, Entry>,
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

    fn persist(&self, game: &GameRecord, expected: Option<&str>) -> Result<(String, usize)> {
        let bytes = rmp_serde::to_vec_named(game)?;
        if let Some(key) = expected {
            if files::digest(&bytes) != key {
                return Err(format!("Rebuilt features disagree with {key}").into());
            }
        }
        Ok((Blob::Features.put(self.data, &bytes)?, bytes.len()))
    }

    pub(super) fn store(&mut self, game: GameRecord) -> Result<(Option<String>, usize)> {
        if game.decisions.is_empty() {
            return Ok((None, 0));
        }
        let (key, size) = self.persist(&game, None)?;
        self.keep(&key, game);
        Ok((Some(key), size))
    }

    pub fn get(&mut self, loc: &Locator) -> Result<Rc<GameRecord>> {
        let key = loc
            .features
            .as_deref()
            .ok_or("Missing training examples.")?;
        if let Some(entry) = self.entries.get(key) {
            return Ok(Rc::clone(&entry.game));
        }
        let path = Blob::Features.path(self.data, key)?;
        let game = if path.try_exists()? {
            rmp_serde::from_slice(&files::checked(&path, key)?)?
        } else {
            let raw: Record = serde_json::from_slice(&Blob::Game.read(self.data, &loc.raw)?)?;
            let decoded = replay::decode(
                &raw,
                self.model,
                None,
                self.training.policy_target,
                |_, _| {},
            )?;
            self.persist(&decoded.game, Some(key))?;
            decoded.game
        };
        Ok(self.keep(key, game))
    }

    fn keep(&mut self, key: &str, game: GameRecord) -> Rc<GameRecord> {
        let bytes = game.bytes();
        let game = Rc::new(game);
        if bytes <= self.capacity && !self.entries.contains_key(key) {
            while self.capacity - self.used < bytes {
                let (_, oldest) = self.entries.remove_lru().unwrap();
                self.used -= oldest.bytes;
            }
            self.used += bytes;
            self.entries.insert(
                key.to_owned(),
                Entry {
                    bytes,
                    game: Rc::clone(&game),
                },
            );
        }
        game
    }
}
