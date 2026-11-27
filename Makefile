.PHONY: run test docker-build docker-up

run:
	python3 -m server.edge_server

test:
	python3 -m unittest discover -s tests -v

docker-build:
	docker build -t pastel-skyline-edge:latest .

docker-up:
	docker compose up --build
